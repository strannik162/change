// Search that improves an existing run instead of building one from nothing.
//
// The recorded run is cut into windows. For one window the search proposes
// timings for that window's inputs -- a population of them, or a tree over them --
// replays each from the world the window starts in, and keeps the first timing
// that still reaches the window's target. A window the search cannot improve is
// committed exactly as recorded, so the result is never longer than the run it
// came from, and no window can cost more ticks than the recording spends there.
#include "tas_evo.h"

#include <math.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#define TAS_EVO_MAX_NODES 20000
// Changes a node may add to its parent's timing.
#define TAS_EVO_WIDTH 6
// How many changes deep a timing may go.
#define TAS_EVO_TREE_DEPTH 24
// The timings of one tick the tree may try: the recorded one, pressing one way or
// the other, and each of the buttons flipped.
#define TAS_EVO_VARIANTS 7
// Replays of one window before it is committed, in units of `population`.
#define TAS_EVO_WORK 1

// A node is a whole timing of the window: the root is the recording, and every
// step below it changes one more tick. The tree therefore explores timings rather
// than prefixes of them, which is what lets it get anywhere inside a window.
typedef struct evo_node_t {
  int parent;
  int first_child;
  int next_sibling;
  int tick;    // which tick of the window this node changes
  int variant; // and how
  int depth;
  int tried;
  int visits;
  float value;
} evo_node_t;

struct tas_evo_run_t {
  const tas_api_t *api;
  tas_evo_params_t p;
  int track, group, player, players, record_size;
  int first_tick, last_tick, ref_count, world_shift;
  int f_direction, f_jump, f_hook, f_fire;

  // The recorded path: where the tee was and how far along it had got.
  float *ref_s;
  ft_vec2 *ref_pos;
  // The recorded inputs, one block per player.
  uint8_t *ref_inputs;
  // One step's worth of inputs for every player.
  uint8_t *inputs;

  ft_world *front;   // the run as it stands at the window's edge
  ft_world *scratch; // what a candidate is replayed in

  int *targets;
  int target_count, target_index;

  int cur_tick;       // ticks the found run has spent
  int cur_index;      // where it is along the recorded path
  float cur_s;        // and how far along that is, in world units
  int win_start_index, win_target_index, win_span;
  float win_start_s, win_target_s;

  int out_count, out_capacity;
  uint8_t *out;

  // Genetic: the population, its scores, and the order they sort into.
  uint8_t *pop;
  float *fit;
  int *order;
  int gen, units;

  // Monte Carlo: the tree and the buffers a simulation walks through.
  evo_node_t *nodes;
  int node_count;
  int *path;
  uint8_t *steps;
  int *tried_variant;

  bool window_open;
  int best_len;
  uint8_t *best_seq;
  int best_arrival;
  float best_value;

  int sims;
  int state; // 0 working, 1 finished, -1 failed
  char error[256];
  tas_evo_result_t result;
  unsigned rng;
};

static bool evo_fail(tas_evo_run_t *run, const char *fmt, ...) {
  va_list args;
  va_start(args, fmt);
  vsnprintf(run->error, sizeof(run->error), fmt, args);
  va_end(args);
  run->state = -1;
  return false;
}

static double evo_now(void) {
  return (double)clock() / (double)CLOCKS_PER_SEC;
}

static unsigned evo_random(tas_evo_run_t *run) {
  unsigned x = run->rng;
  x ^= x << 13;
  x ^= x >> 17;
  x ^= x << 5;
  run->rng = x ? x : 0x9e3779b9u;
  return run->rng;
}

static int evo_roll(tas_evo_run_t *run, int limit) {
  if (limit <= 0) return 0;
  return (int)(evo_random(run) % (unsigned)limit);
}

static const uint8_t *evo_ref_input(const tas_evo_run_t *run, int player, int index) {
  if (index < 0) index = 0;
  if (index >= run->ref_count) index = run->ref_count - 1;
  return run->ref_inputs + ((size_t)player * (size_t)run->ref_count + (size_t)index) * run->record_size;
}

// A step's inputs for every player: `own` (this player's record) if given, the
// recording otherwise. Other players always replay the recording.
static void evo_fill_inputs(tas_evo_run_t *run, const uint8_t *own, int index) {
  for (int player = 0; player < run->players; ++player) {
    uint8_t *record = run->inputs + (size_t)player * run->record_size;
    if (player == run->player && own)
      memcpy(record, own, run->record_size);
    else
      memcpy(record, evo_ref_input(run, player, index), run->record_size);
  }
}

static bool evo_step_world(tas_evo_run_t *run, ft_world *world, const uint8_t *own, int index) {
  evo_fill_inputs(run, own, index);
  ++run->sims;
  return run->api->step_world(world, run->inputs, (uint32_t)run->players);
}

// How far along the recorded path a point is, searched only over the stretch this
// window can reach.
static void evo_project(const tas_evo_run_t *run, ft_vec2 point, float *out_s, float *out_dist) {
  int lo = run->win_start_index - 8;
  int hi = run->win_target_index + 8;
  if (lo < 0) lo = 0;
  if (hi > run->ref_count - 2) hi = run->ref_count - 2;
  if (hi < lo) {
    *out_s = run->win_start_s;
    *out_dist = 0.f;
    return;
  }
  float best_d2 = -1.f, best_s = 0.f;
  for (int i = lo; i <= hi; ++i) {
    const ft_vec2 a = run->ref_pos[i];
    const ft_vec2 b = run->ref_pos[i + 1];
    const float ex = b.x - a.x, ey = b.y - a.y;
    const float len2 = ex * ex + ey * ey;
    float t = 0.f;
    if (len2 > 1e-6f) {
      t = ((point.x - a.x) * ex + (point.y - a.y) * ey) / len2;
      if (t < 0.f) t = 0.f;
      if (t > 1.f) t = 1.f;
    }
    const float px = a.x + ex * t, py = a.y + ey * t;
    const float dx = point.x - px, dy = point.y - py;
    const float d2 = dx * dx + dy * dy;
    if (best_d2 < 0.f || d2 < best_d2) {
      best_d2 = d2;
      best_s = run->ref_s[i] + (run->ref_s[i + 1] - run->ref_s[i]) * t;
    }
  }
  *out_s = best_s;
  *out_dist = best_d2 > 0.f ? sqrtf(best_d2) : 0.f;
}

static int evo_index_at_s(const tas_evo_run_t *run, float s) {
  int lo = run->win_start_index;
  int hi = run->ref_count - 1;
  while (lo < hi) {
    const int mid = lo + (hi - lo + 1) / 2;
    if (run->ref_s[mid] <= s + 0.001f)
      lo = mid;
    else
      hi = mid - 1;
  }
  return lo;
}

static bool evo_front_view(tas_evo_run_t *run, ft_player_view *out) {
  out->struct_size = sizeof(*out);
  return run->api->world_player_view(run->front, run->player, out);
}

// Reads where the run stands along the recorded path from its own world.
static void evo_refresh_front(tas_evo_run_t *run) {
  ft_player_view view;
  if (!evo_front_view(run, &view)) return;
  float s = run->cur_s, dist = 0.f;
  evo_project(run, view.position, &s, &dist);
  run->cur_s = s;
  const int index = evo_index_at_s(run, s);
  if (index > run->cur_index) run->cur_index = index;
}

// --- scoring ---------------------------------------------------------------

// Replays `len` of this player's records from the window's starting world, then --
// if `rollout` -- the recording for the rest of the window. Reports the tick the
// target was reached on (0 if it was not), the arc won and the worst distance
// from the recorded path along the way.
static void evo_play(tas_evo_run_t *run, const uint8_t *seq, int len, bool rollout, int *out_arrival,
                     float *out_end_s, float *out_worst, float *out_prefix_s) {
  run->api->copy_world(run->scratch, run->front);
  const int span = run->win_span;
  const int total = rollout ? span : len;
  float s = run->win_start_s;
  float worst = 0.f;
  float prefix_s = run->win_start_s;
  int arrival = 0;
  for (int i = 0; i < total; ++i) {
    const uint8_t *own = seq && i < len ? seq + (size_t)i * run->record_size : NULL;
    if (!own && !rollout && i >= len) break;
    if (!evo_step_world(run, run->scratch, own, run->win_start_index + i)) break;
    ft_player_view view = {.struct_size = sizeof view};
    if (!run->api->world_player_view(run->scratch, run->player, &view)) break;
    float dist = 0.f;
    evo_project(run, view.position, &s, &dist);
    if (dist > worst) worst = dist;
    // How far the search's own records got, before the recording took over.
    if (i == len - 1) prefix_s = s;
    if (s >= run->win_target_s - 0.001f) {
      arrival = i + 1;
      if (i < len) prefix_s = s;
      break;
    }
  }
  *out_arrival = arrival;
  *out_end_s = s;
  *out_worst = worst;
  if (out_prefix_s) *out_prefix_s = prefix_s;
}

static float evo_score(const tas_evo_run_t *run, int arrival, float end_s, float worst) {
  if (arrival > 0) {
    // Reaching the target is what matters, then doing it sooner. The rest of the
    // score only breaks ties between timings that arrive together.
    const float sooner = (float)(run->win_span - arrival);
    return 1.0e6f + sooner * 1000.f - run->p.deviation_penalty * worst;
  }
  const float want = run->win_target_s - run->win_start_s;
  const float got = end_s - run->win_start_s;
  float frac = want > 0.001f ? got / want : 0.f;
  if (frac < 0.f) frac = 0.f;
  return frac * 100.f - run->p.deviation_penalty * worst * 0.01f;
}

// --- mutations -------------------------------------------------------------

// Changes one enabled field of a record. `strength` 0 keeps it as it is, which is
// what makes the recorded timing one of the candidates.
static unsigned evo_next(unsigned *state) {
  unsigned x = *state;
  x ^= x << 13;
  x ^= x >> 17;
  x ^= x << 5;
  *state = x ? x : 0x9e3779b9u;
  return *state;
}

static void evo_mutate_state(tas_evo_run_t *run, uint8_t *record, unsigned *state) {
  const tas_api_t *api = run->api;
  int fields[4];
  int count = 0;
  if (run->p.vary_direction) fields[count++] = run->f_direction;
  if (run->p.vary_jump) fields[count++] = run->f_jump;
  if (run->p.vary_hook) fields[count++] = run->f_hook;
  if (run->p.vary_fire) fields[count++] = run->f_fire;
  if (count <= 0) return;
  const int field = fields[evo_next(state) % (unsigned)count];
  if (field == run->f_direction) {
    static const long long values[3] = {-1, 0, 1};
    api->input_set(record, field, values[evo_next(state) % 3u]);
  } else {
    api->input_set(record, field, (evo_next(state) % 2u) ? 1 : 0);
  }
}

// Changes one enabled field, taking the choice from the run's own generator.
static void evo_mutate(tas_evo_run_t *run, uint8_t *record, int strength) {
  if (strength <= 0) return;
  evo_mutate_state(run, record, &run->rng);
}

// The n-th timing of one tick: 0 is the recording, the rest are fixed mutations of
// it, so the tree explores the same candidates in the same order every run.
static void evo_variant(tas_evo_run_t *run, uint8_t *record, int index, int variant) {
  memcpy(record, evo_ref_input(run, run->player, index), run->record_size);
  const tas_api_t *api = run->api;
  // The same tick and the same variant mean the same timing every time the tree
  // looks at them, and each variant is a move a player would actually make:
  // pressing one way, letting go, or flipping one button. Random mutations spread
  // over four fields would almost never press where the run does not.
  if (variant >= 1 && variant <= 3 && run->p.vary_direction) {
    api->input_set(record, run->f_direction, variant == 1 ? 1 : (variant == 2 ? 0 : -1));
    return;
  }
  if (variant == 4 && run->p.vary_jump) {
    api->input_set(record, run->f_jump, api->input_get(record, run->f_jump) ? 0 : 1);
    return;
  }
  if (variant == 5 && run->p.vary_hook) {
    api->input_set(record, run->f_hook, api->input_get(record, run->f_hook) ? 0 : 1);
    return;
  }
  if (variant == 6 && run->p.vary_fire) {
    api->input_set(record, run->f_fire, api->input_get(record, run->f_fire) ? 0 : 1);
    return;
  }
  // A variant the game cannot express falls back on changing whatever it can.
  if (variant > 0) {
    unsigned state = (unsigned)index * 2654435761u ^ (unsigned)variant * 40503u ^ 0x9e3779b9u;
    evo_mutate_state(run, record, &state);
  }
}

// --- windows ---------------------------------------------------------------

static bool evo_open_window(tas_evo_run_t *run) {
  if (run->target_index >= run->target_count) {
    run->state = 1;
    return false;
  }
  const int target = run->targets[run->target_index];
  run->win_target_index = target;
  run->win_target_s = run->ref_s[target];
  int start = run->cur_index;
  if (start < 0) start = 0;
  if (start >= target) start = target - 1;
  if (start < 0) start = 0;
  run->win_start_index = start;
  run->win_start_s = run->ref_s[start];
  run->win_span = target - start;
  if (run->win_span < 1) run->win_span = 1;
  if (run->win_span > TAS_EVO_MAX_WINDOW) run->win_span = TAS_EVO_MAX_WINDOW;
  run->best_arrival = 0;
  run->best_len = 0;
  run->best_value = -1e30f;
  run->gen = 0;
  run->units = 0;
  run->node_count = 0;
  if (run->best_value < -1e29f) run->best_value = -1e30f;
  return true;
}

static void evo_store_best(tas_evo_run_t *run, const uint8_t *seq, int arrival, float value) {
  if (arrival <= 0) return;
  // An arrival that takes more ticks than the best so far is not an improvement;
  // among arrivals on the same tick the one that stays closer to the path wins.
  if (run->best_arrival > 0 && arrival > run->best_arrival) return;
  if (run->best_arrival > 0 && arrival == run->best_arrival && value <= run->best_value) return;
  memcpy(run->best_seq, seq, (size_t)arrival * run->record_size);
  run->best_arrival = arrival;
  run->best_len = arrival;
  run->best_value = value;
}

static bool evo_push_record(tas_evo_run_t *run, const uint8_t *own, int index) {
  if (run->out_count >= run->out_capacity) return false;
  uint8_t *record = run->out + (size_t)run->out_count * run->record_size;
  if (own)
    memcpy(record, own, run->record_size);
  else
    memcpy(record, evo_ref_input(run, run->player, index), run->record_size);
  ++run->out_count;
  return true;
}

// Commits the window: the found timing if one was found, the recording otherwise.
// The run's own world is stepped along, so the next window starts where this one
// ended.
// Judges the run once every window is written: a run that ends off the recorded
// path, or that never got to the last target, is not a shortcut however few ticks
// it took.
static void evo_finish(tas_evo_run_t *run) {
  ft_player_view view;
  bool ok = false;
  float s = run->cur_s, dist = 0.f;
  if (evo_front_view(run, &view)) {
    evo_project(run, view.position, &s, &dist);
    ok = true;
  }
  const int last = run->targets[run->target_count - 1];
  const bool reached = run->cur_index + 1 >= last;
  run->result.degraded = !ok || dist > run->p.corridor * 8.f || !reached;
  if (run->result.degraded)
    run->api->log(FT_LOG_WARN, "TAS Search",
                  "the found run leaves the recorded path at its end, so it is not offered as a result");
}

static bool evo_commit_window(tas_evo_run_t *run) {
  const bool found = run->best_arrival > 0;
  const int len = found ? run->best_arrival : run->win_span;
  const uint8_t *seq = found ? run->best_seq : NULL;
  const int before = run->out_count;

  for (int i = 0; i < len; ++i) {
    const uint8_t *own = seq ? seq + (size_t)i * run->record_size : NULL;
    if (!evo_push_record(run, own, run->win_start_index + i))
      return evo_fail(run, "the found run did not fit the output buffer");
    if (!evo_step_world(run, run->front, own, run->win_start_index + i))
      return evo_fail(run, "the host refused a step while writing the window");
  }

  run->cur_tick += len;
  evo_refresh_front(run);
  // The recorded window reaches its target only from where the recording was. A run
  // that got ahead is somewhere else, and writing the recording there does not get
  // it to the window's end -- which makes the rest of the run a guess, not a result.
  if (!found && run->cur_s < run->win_target_s - 0.5f) {
    // Nothing of this window is kept: the run ends where its last good window did,
    // so what it reports is a run it actually has.
    run->out_count = before;
    run->result.degraded = true;
    run->state = 1;
    run->api->log(FT_LOG_WARN, "TAS Search",
                  "the recorded inputs no longer reach the window's end from where the run got to");
    return true;
  }
  run->cur_index = run->win_target_index;
  run->cur_s = run->win_target_s;
  ++run->target_index;
  if (run->target_index >= run->target_count) {
    run->state = 1;
    evo_finish(run);
  }
  return true;
}

// --- genetic ---------------------------------------------------------------

static void evo_ga_seed(tas_evo_run_t *run) {
  const int rs = run->record_size;
  const int n = run->p.population;
  for (int i = 0; i < n; ++i) {
    uint8_t *seq = run->pop + (size_t)i * (size_t)run->win_span * rs;
    for (int t = 0; t < run->win_span; ++t) {
      uint8_t *record = seq + (size_t)t * rs;
      memcpy(record, evo_ref_input(run, run->player, run->win_start_index + t), rs);
      // The first individual is the recording itself, untouched.
      if (i > 0) evo_mutate(run, record, evo_roll(run, 100) < 12 ? 1 : 0);
    }
  }
}

static void evo_ga_sort(tas_evo_run_t *run) {
  const int n = run->p.population;
  for (int i = 0; i < n; ++i) run->order[i] = i;
  for (int i = 1; i < n; ++i) {
    const int key = run->order[i];
    const float value = run->fit[key];
    int j = i - 1;
    while (j >= 0 && run->fit[run->order[j]] < value) {
      run->order[j + 1] = run->order[j];
      --j;
    }
    run->order[j + 1] = key;
  }
}

// One generation: score everybody, keep the best, breed the rest.
static void evo_ga_step(tas_evo_run_t *run) {
  const int rs = run->record_size;
  const int n = run->p.population;
  const int span = run->win_span;
  for (int i = 0; i < n; ++i) {
    const uint8_t *seq = run->pop + (size_t)i * (size_t)span * rs;
    int arrival = 0;
    float end_s = run->win_start_s, worst = 0.f;
    evo_play(run, seq, span, false, &arrival, &end_s, &worst, NULL);
    run->fit[i] = evo_score(run, arrival, end_s, worst);
    if (arrival > 0) evo_store_best(run, seq, arrival, run->fit[i]);
  }

  evo_ga_sort(run);

  const int keep = n / 4 > 1 ? n / 4 : 1;
  // The best of this generation is copied out; the rest of the population is bred
  // from the survivors, so a lucky timing is not lost to a bad pairing.
  for (int i = keep; i < n; ++i) {
    uint8_t *child = run->pop + (size_t)i * (size_t)span * rs;
    const int pa = run->order[evo_roll(run, keep)];
    const int pb = run->order[evo_roll(run, keep)];
    const uint8_t *a = run->pop + (size_t)pa * (size_t)span * rs;
    const uint8_t *b = run->pop + (size_t)pb * (size_t)span * rs;
    for (int t = 0; t < span; ++t) {
      const uint8_t *from = evo_roll(run, 2) ? a : b;
      uint8_t *record = child + (size_t)t * rs;
      memcpy(record, from + (size_t)t * rs, rs);
      // A window of a hundred ticks with a rate this low still moves a handful of
      // them every generation.
      evo_mutate(run, record, evo_roll(run, 1000) < 60 ? 1 : 0);
    }
  }
}

// --- monte carlo -----------------------------------------------------------

static int evo_node_add(tas_evo_run_t *run, int parent, int tick, int variant) {
  if (run->node_count >= TAS_EVO_MAX_NODES) return -1;
  evo_node_t *node = &run->nodes[run->node_count];
  node->parent = parent;
  node->first_child = -1;
  node->next_sibling = -1;
  node->tick = parent >= 0 ? tick : -1;
  node->depth = parent >= 0 ? run->nodes[parent].depth + 1 : 0;
  node->tried = 0;
  node->variant = variant;
  // A child starts with the promise of its parent, so the tree keeps digging along
  // the line that is paying off instead of spreading over every timing first.
  node->visits = 1;
  node->value = parent >= 0 ? run->nodes[parent].value : 0.f;
  if (parent >= 0) {
    evo_node_t *up = &run->nodes[parent];
    node->next_sibling = up->first_child;
    up->first_child = run->node_count;
  }
  return run->node_count++;
}

static float evo_uct(const tas_evo_run_t *run, const evo_node_t *node, int total) {
  (void)run;
  const float mean = node->visits > 0 ? node->value / (float)node->visits : 0.f;
  const float explore = 1.2f * sqrtf(logf((float)total + 1.f) / (float)(node->visits + 1));
  return mean + explore;
}

// What a trial is worth to the tree, on a scale where reaching the target at all
// beats any amount of progress short of it.
static float evo_value(const tas_evo_run_t *run, int arrival, float end_s, int len) {
  if (arrival > 0) return 3.f + (float)(run->win_span - arrival) / (float)run->win_span;
  const float want = run->win_target_s - run->win_start_s;
  const float got = end_s - run->win_start_s;
  const float frac = want > 0.001f ? got / want : 0.f;
  // Being a long way in means little when it took many ticks to get there: the
  // tree is scored on how fast the progress came, so a branch that keeps pace with
  // the recording scores 1 whatever depth it is at, and a slower one scores less.
  const float depth = run->win_span > 0 ? (float)len / (float)run->win_span : 1.f;
  float rate = depth > 0.001f ? frac / depth : 0.f;
  if (rate < 0.f) rate = 0.f;
  if (rate > 2.9f) rate = 2.9f;
  return rate;
}

// One trial of the tree: walk down by promise, try a timing of this tick that has
// not been tried, finish the window with the recording, and hand the value back up.
static void evo_build_sequence(tas_evo_run_t *run, int node, uint8_t *seq) {
  const int rs = run->record_size;
  for (int t = 0; t < run->win_span; ++t)
    memcpy(seq + (size_t)t * rs, evo_ref_input(run, run->player, run->win_start_index + t), rs);
  int count = 0;
  for (int walk = node; walk > 0 && count < TAS_EVO_MAX_WINDOW; walk = run->nodes[walk].parent) run->path[count++] = walk;
  // Oldest change first: a later one on the same tick is meant to override it.
  for (int i = count - 1; i >= 0; --i) {
    const evo_node_t *each = &run->nodes[run->path[i]];
    if (each->tick < 0 || each->tick >= run->win_span) continue;
    evo_variant(run, seq + (size_t)each->tick * rs, run->win_start_index + each->tick, each->variant);
  }
}

// One trial: walk down by promise, add one change that has not been tried at the
// node reached, score the whole timing, and hand the value back up.
static bool evo_mc_simulate(tas_evo_run_t *run) {
  const int span = run->win_span;
  if (run->node_count == 0 && evo_node_add(run, -1, 0, 0) < 0) return evo_fail(run, "out of memory for the tree");

  int node = 0;
  while (run->nodes[node].depth < TAS_EVO_TREE_DEPTH) {
    if (run->nodes[node].tried < TAS_EVO_WIDTH) {
      const int tried = run->nodes[node].tried++;
      // Spread the new changes over the whole window instead of piling them on the
      // first few ticks.
      const unsigned pick = (unsigned)node * 2654435761u + (unsigned)tried * 40503u + 12345u;
      const int tick = (int)(pick % (unsigned)span);
      const int variant = 1 + (int)((pick >> 8) % (unsigned)(TAS_EVO_VARIANTS - 1));
      const int child = evo_node_add(run, node, tick, variant);
      if (child < 0) break; // the tree is full: judge the branch we are on
      node = child;
      break;
    }
    const int total = run->nodes[node].visits;
    int best = -1;
    float best_value = -1e30f;
    for (int child = run->nodes[node].first_child; child >= 0; child = run->nodes[child].next_sibling) {
      const float value = evo_uct(run, &run->nodes[child], total);
      if (value > best_value) {
        best_value = value;
        best = child;
      }
    }
    if (best < 0) break;
    node = best;
  }

  int count = 0;
  for (int walk = node; walk >= 0 && count < TAS_EVO_MAX_WINDOW + 2; walk = run->nodes[walk].parent) run->path[count++] = walk;

  evo_build_sequence(run, node, run->steps);
  int arrival = 0;
  float end_s = run->win_start_s, worst = 0.f;
  evo_play(run, run->steps, span, false, &arrival, &end_s, &worst, NULL);
  const float value = evo_value(run, arrival, end_s, span);
  if (arrival > 0) evo_store_best(run, run->steps, arrival, evo_score(run, arrival, end_s, worst));

  for (int i = 0; i < count; ++i) {
    evo_node_t *each = &run->nodes[run->path[i]];
    ++each->visits;
    each->value += value;
  }
  return true;
}

// --- driving the search ----------------------------------------------------

static void evo_work(tas_evo_run_t *run) {
  if (run->p.mode == TAS_EVO_MODE_MONTE_CARLO)
    evo_mc_simulate(run);
  else
    evo_ga_step(run);
  ++run->units;
}

static bool evo_window_done(const tas_evo_run_t *run) {
  if (run->p.mode == TAS_EVO_MODE_MONTE_CARLO) return run->units >= run->p.population * TAS_EVO_WORK;
  return run->units >= run->p.population;
}

static bool evo_start_window(tas_evo_run_t *run) {
  if (!evo_open_window(run)) return false;
  if (run->p.mode == TAS_EVO_MODE_MONTE_CARLO) {
    run->node_count = 0;
    if (evo_node_add(run, -1, 0, 0) < 0) return evo_fail(run, "out of memory for the tree");
    return true;
  }
  evo_ga_seed(run);
  return true;
}

int tas_evo_step(tas_evo_run_t *run, double budget_seconds) {
  if (!run) return -1;
  if (run->state != 0) return run->state;
  const double started = evo_now();
  const double budget = budget_seconds > 0.0 ? budget_seconds : 0.0;
  do {
    if (!run->window_open) {
      if (!evo_start_window(run)) return run->state;
      run->window_open = true;
    }
    evo_work(run);
    if (run->state < 0) return run->state;
    if (evo_window_done(run)) {
      run->window_open = false;
      if (!evo_commit_window(run)) return run->state;
    }
  } while (run->state == 0 && evo_now() - started < budget);
  return run->state;
}

bool tas_evo_done(const tas_evo_run_t *run) { return run && run->state == 1; }

const char *tas_evo_error(const tas_evo_run_t *run) { return run ? run->error : "no run"; }

float tas_evo_progress(const tas_evo_run_t *run) {
  if (!run) return 0.f;
  if (run->target_count <= 0) return 0.f;
  // The work inside one window counts too: with a window of several hundred ticks
  // a bar that only moves between windows looks frozen.
  const float limit = run->p.mode == TAS_EVO_MODE_MONTE_CARLO ? (float)(run->p.population * TAS_EVO_WORK)
                                                              : (float)(run->p.population > 0 ? run->p.population : 1);
  float within = limit > 0.f ? (float)run->units / limit : 0.f;
  if (within > 0.99f) within = 0.99f;
  return ((float)run->target_index + within) / (float)run->target_count;
}

bool tas_evo_result(const tas_evo_run_t *run, tas_evo_result_t *out) {
  if (!run || !out) return false;
  if (run->state != 1) return false;
  tas_evo_result_t result = run->result;
  result.ticks = run->out_count;
  // The recorded ticks the searched windows cover, which is the whole run only
  // when the search was asked to go to the end.
  result.reference_ticks = run->target_index > 0 ? run->targets[run->target_index - 1] : 0;
  result.sims = run->sims;
  result.start_tick = run->first_tick;
  result.windows = run->target_index;
  result.players = run->players;
  *out = result;
  return true;
}

const void *tas_evo_records(const tas_evo_run_t *run, int *count) {
  if (count) *count = run ? run->out_count : 0;
  return run ? run->out : NULL;
}

void tas_evo_destroy(tas_evo_run_t *run) {
  if (!run) return;
  if (run->front) run->api->destroy_world(run->front);
  if (run->scratch) run->api->destroy_world(run->scratch);
  free(run->ref_s);
  free(run->ref_pos);
  free(run->ref_inputs);
  free(run->inputs);
  free(run->targets);
  free(run->out);
  free(run->pop);
  free(run->fit);
  free(run->order);
  free(run->nodes);
  free(run->path);
  free(run->steps);
  free(run->best_seq);
  free(run->tried_variant);
  free(run);
}

// --- setting up ------------------------------------------------------------

// The host may report the world a tick or two off the tick the track has the tee
// at; the shift is whatever makes the two agree, and it has to be known before
// anything is stepped.
static int evo_detect_world_shift(tas_evo_run_t *run) {
  ft_vec2 want;
  if (!run->api->get_track_position_at(run->track, run->first_tick, &want)) return 0;
  for (int k = 0; k <= 64; ++k) {
    for (int pass = 0; pass < (k == 0 ? 1 : 2); ++pass) {
      const int delta = pass == 0 ? k : -k;
      ft_world *world = run->api->get_track_world_state_at(run->track, run->first_tick + delta);
      if (!world) continue;
      ft_player_view view = {.struct_size = sizeof view};
      const bool ok = run->api->world_player_view(world, run->player, &view);
      run->api->destroy_world(world);
      if (ok && fabsf(view.position.x - want.x) < 0.01f && fabsf(view.position.y - want.y) < 0.01f) return delta;
    }
  }
  return 0;
}

static bool evo_build_reference(tas_evo_run_t *run) {
  const tas_api_t *api = run->api;
  run->ref_count = run->last_tick - run->first_tick + 1;
  if (run->ref_count < 2) return evo_fail(run, "the track has too few input ticks to search");
  run->ref_s = (float *)calloc((size_t)run->ref_count, sizeof(*run->ref_s));
  run->ref_pos = (ft_vec2 *)calloc((size_t)run->ref_count, sizeof(*run->ref_pos));
  run->ref_inputs = (uint8_t *)calloc((size_t)run->ref_count * (size_t)run->players, run->record_size);
  run->inputs = (uint8_t *)calloc((size_t)run->players, run->record_size);
  if (!run->ref_s || !run->ref_pos || !run->ref_inputs || !run->inputs) return evo_fail(run, "out of memory");

  for (int i = 0; i < run->ref_count; ++i) {
    if (!api->get_track_position_at(run->track, run->first_tick + i, &run->ref_pos[i]))
      return evo_fail(run, "the host could not give the path at tick %d", run->first_tick + i);
    if (i > 0) {
      const float dx = run->ref_pos[i].x - run->ref_pos[i - 1].x;
      const float dy = run->ref_pos[i].y - run->ref_pos[i - 1].y;
      run->ref_s[i] = run->ref_s[i - 1] + sqrtf(dx * dx + dy * dy);
    }
  }

  for (int player = 0; player < run->players; ++player) {
    const int player_track = player == run->player ? run->track : api->get_group_track(run->group, player);
    uint8_t *base = run->ref_inputs + (size_t)player * (size_t)run->ref_count * run->record_size;
    api->input_default(base);
    int missing = 0;
    for (int i = 0; i < run->ref_count; ++i) {
      uint8_t *record = base + (size_t)i * run->record_size;
      int snippet = -1, offset = 0, available = 0;
      if (player_track >= 0 &&
          api->find_snippet_at(player_track, run->first_tick + i, &snippet, &offset, &available) && snippet >= 0 &&
          available > 0 && api->get_inputs(snippet, offset, 1, record, run->record_size)) {
        continue;
      }
      // A tick the timeline does not author holds the last one, exactly as the
      // editor plays it.
      if (i > 0)
        memcpy(record, record - run->record_size, run->record_size);
      else
        api->input_default(record);
      ++missing;
    }
    if (missing == run->ref_count) return evo_fail(run, "the track has no recorded input to start from");
  }
  return true;
}

// Does stepping the world with the recorded inputs put the tee where the track
// says it was? If not, the search would be improving a run it cannot reproduce.
static void evo_probe(tas_evo_run_t *run) {
  const int limit = run->ref_count - 1 < 64 ? run->ref_count - 1 : 64;
  ft_world *probe = run->api->clone_world(run->front);
  if (!probe) return;
  float worst = 0.f;
  int worst_tick = run->first_tick;
  for (int i = 0; i < limit; ++i) {
    evo_fill_inputs(run, evo_ref_input(run, run->player, i), i);
    if (!run->api->step_world(probe, run->inputs, (uint32_t)run->players)) break;
    ft_player_view view = {.struct_size = sizeof view};
    if (!run->api->world_player_view(probe, run->player, &view)) break;
    const float dx = view.position.x - run->ref_pos[i + 1].x;
    const float dy = view.position.y - run->ref_pos[i + 1].y;
    const float distance = sqrtf(dx * dx + dy * dy);
    if (distance > worst) {
      worst = distance;
      worst_tick = run->first_tick + i;
    }
  }
  run->api->destroy_world(probe);
  char message[256];
  if (worst > 4.f) {
    snprintf(message, sizeof(message),
             "the search does not reproduce the recording: by tick %d the tee is %.0f units from where the track has "
             "it. Another player's inputs, or an input effect, are not being applied.",
             worst_tick, worst);
    run->api->log(FT_LOG_WARN, "TAS Search", message);
  } else {
    snprintf(message, sizeof(message), "simulation matches the recording (worst gap %.2f units over %d ticks)", worst,
             limit);
    run->api->log(FT_LOG_INFO, "TAS Search", message);
  }
}

tas_evo_run_t *tas_evo_begin(const tas_api_t *api, int track, int start_tick, const tas_evo_params_t *params,
                             char *error, size_t error_size) {
  if (error && error_size) error[0] = '\0';
  if (!api || !params) return NULL;
  tas_evo_run_t *run = (tas_evo_run_t *)calloc(1, sizeof(*run));
  if (!run) return NULL;
  run->api = api;
  run->p = *params;
  run->track = track;
  run->rng = 0x9e3779b9u;
  run->group = -1;
  if (run->p.window < 1) run->p.window = 1;
  if (run->p.window > TAS_EVO_MAX_WINDOW) run->p.window = TAS_EVO_MAX_WINDOW;
  if (run->p.population < 2) run->p.population = 2;
  // The tree needs far more trials than a population needs individuals, and its
  // memory does not grow with them.
  const int ceiling = run->p.mode == TAS_EVO_MODE_MONTE_CARLO ? 200000 : TAS_EVO_MAX_POP;
  if (run->p.population > ceiling) run->p.population = ceiling;
  if (run->p.population % 2) ++run->p.population;
  if (!(run->p.corridor > 0.f)) run->p.corridor = 1.f;
  if (run->p.deviation_penalty < 0.f) run->p.deviation_penalty = 0.f;
  if (run->p.mode != TAS_EVO_MODE_MONTE_CARLO) run->p.mode = TAS_EVO_MODE_GENETIC;

  run->record_size = api->input_record_size();
  run->first_tick = start_tick;
  run->cur_tick = start_tick;
  if (run->record_size == 0) {
    evo_fail(run, "the active game describes no input records");
    goto fail;
  }
  if (track < 0) {
    evo_fail(run, "no track selected");
    goto fail;
  }

  run->player = api->get_track_player(track, &run->group);
  if (run->player < 0 || run->group < 0) {
    evo_fail(run, "the selected track is not part of a simulated group");
    goto fail;
  }

  {
    const char *ids[4] = {"direction", "jump", "hook", "fire"};
    int fields[4];
    for (int i = 0; i < 4; ++i) {
      fields[i] = api->input_field_index(ids[i]);
      const bool needed = (i == 0 && run->p.vary_direction) || (i == 1 && run->p.vary_jump) ||
                          (i == 2 && run->p.vary_hook) || (i == 3 && run->p.vary_fire);
      if (fields[i] < 0 && needed) {
        evo_fail(run, "this game has no '%s' input field", ids[i]);
        goto fail;
      }
    }
    run->f_direction = fields[0];
    run->f_jump = fields[1];
    run->f_hook = fields[2];
    run->f_fire = fields[3];
    if (!run->p.vary_direction && !run->p.vary_jump && !run->p.vary_hook && !run->p.vary_fire) {
      evo_fail(run, "nothing is allowed to change: pick at least one input to search");
      goto fail;
    }
  }

  run->last_tick = api->get_track_last_tick(track);
  if (run->last_tick <= run->first_tick) {
    evo_fail(run, "the track has no input from tick %d on", run->first_tick);
    goto fail;
  }

  run->world_shift = evo_detect_world_shift(run);
  run->front = api->get_track_world_state_at(track, run->first_tick + run->world_shift);
  if (!run->front) {
    evo_fail(run, "the host could not give the world at tick %d", run->first_tick);
    goto fail;
  }
  run->scratch = api->clone_world(run->front);
  if (!run->scratch) {
    evo_fail(run, "out of memory for the world the search steps");
    goto fail;
  }
  run->players = api->world_player_count(run->front);
  if (run->players < 1) {
    evo_fail(run, "the group's world has no players");
    goto fail;
  }

  if (!evo_build_reference(run)) goto fail;

  {
    const int windows = (run->ref_count - 1 + run->p.window - 1) / run->p.window;
    run->target_count = windows;
    if (run->p.targets > 0 && run->p.targets < windows) run->target_count = run->p.targets;
    run->targets = (int *)calloc((size_t)run->target_count, sizeof(*run->targets));
    // The population is only needed by the genetic mode; the tree carries its own
    // state and would waste the memory of a few hundred sequences.
    if (run->p.mode == TAS_EVO_MODE_GENETIC) {
      run->pop = (uint8_t *)calloc((size_t)run->p.population * (size_t)run->p.window, run->record_size);
      run->fit = (float *)calloc((size_t)run->p.population, sizeof(*run->fit));
      run->order = (int *)calloc((size_t)run->p.population, sizeof(*run->order));
    }
    run->nodes = (evo_node_t *)calloc(TAS_EVO_MAX_NODES, sizeof(*run->nodes));
    run->path = (int *)calloc((size_t)TAS_EVO_MAX_WINDOW + 2, sizeof(*run->path));
    run->steps = (uint8_t *)calloc((size_t)run->p.window, run->record_size);
    run->best_seq = (uint8_t *)calloc((size_t)run->p.window, run->record_size);
    run->out_capacity = run->ref_count + 8;
    run->out = (uint8_t *)calloc((size_t)run->out_capacity, run->record_size);
    const bool ga_ready = run->p.mode != TAS_EVO_MODE_GENETIC || (run->pop && run->fit && run->order);
    if (!run->targets || !ga_ready || !run->nodes || !run->path || !run->steps || !run->best_seq || !run->out) {
      evo_fail(run, "out of memory");
      goto fail;
    }
    for (int i = 0; i < run->target_count; ++i) {
      int index = (i + 1) * run->p.window;
      if (index > run->ref_count - 1) index = run->ref_count - 1;
      run->targets[i] = index;
    }
  }

  run->cur_index = 0;
  run->cur_s = 0.f;
  evo_probe(run);
  return run;

fail:
  if (error && error_size) snprintf(error, error_size, "%s", run->error);
  tas_evo_destroy(run);
  return NULL;
}
