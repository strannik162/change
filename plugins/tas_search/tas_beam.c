#include "tas_beam.h"

#include <math.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define TAS_BEAM_MAX_ACTIONS 48
#define TAS_BEAM_MAX_BEAM 8192
#define TAS_BEAM_MAX_WINDOW 1000
// How many children of one branch may hold beam slots: a handful of near-identical
// shortcuts must not take the whole beam.
#define TAS_BEAM_PER_PARENT 3

enum {
  TAS_AXIS_DIRECTION = 1u << 0,
  TAS_AXIS_JUMP = 1u << 1,
  TAS_AXIS_HOOK = 1u << 2,
  TAS_AXIS_FIRE = 1u << 3,
};

typedef struct tas_action_t {
  int direction, jump, hook, fire;
  unsigned mask; // which of the fields above replace the recorded input
} tas_action_t;

typedef struct tas_node_t {
  float score;
  float progress;
  int32_t parent;
  int32_t action;
  // This branch kept the recorded input, so it is the recording's own line.
  uint8_t faithful;
} tas_node_t;

struct tas_beam_run_t {
  const tas_api_t *api;
  tas_beam_params_t p;
  int track;
  int group;
  int player;      // this track's player inside the group's worlds
  int players;     // players in the group's worlds
  int world_shift; // added to a snippet tick to ask the host for that world
  int first_tick;  // first tick of the searched span, in snippet ticks
  int last_tick;   // last tick carrying input, in snippet ticks
  uint32_t record_size;
  int f_direction, f_target, f_jump, f_fire, f_hook;

  int ref_count;
  float *ref_s;      // arc length of the recorded path at each tick
  ft_vec2 *ref_pos;  // the recorded path
  uint8_t *ref_inputs; // [player][tick], tightly packed records

  int cur_tick; // front of the run found so far
  int win_tick; // tick the open window starts at
  int target_index;
  int target_count;
  int *targets; // reference tick each window aims for
  float win_target_s;

  ft_world **worlds;
  int world_count;

  tas_node_t *layers; // [depth][slot]
  int *layer_count;
  int layer_stride;
  int depth;
  int max_depth;
  // How deep the layers were allocated: a window may be given a couple of extra
  // steps beyond its nominal length, because one that is reached a tick late
  // would otherwise be unreachable at exactly the recorded length.
  int alloc_depth;
  // The reference tick this window has to reach, and how many windows fell back
  // to the recorded inputs.
  int win_target_index;
  // Where the front of the run is along the recorded path, in world units.
  float cur_s;
  // Which branch in `worlds` keeps the recorded inputs: the only one whose whole
  // chain is the recording, which is what makes the result never slower.
  int faithful_slot;
  // The stretch of the recorded path a point of the open window can be on. A
  // branch cannot be further along than the window's target, so projecting onto
  // the whole path every time would be work with no answer in it.
  int project_lo, project_hi;
  // The recorded tick the run has already been at or past. A track that turns
  // back makes the same arc length answer two ticks, and the run only ever moves
  // forward along the path, so the search for the current tick starts here.
  int index_floor;
  // Where the window starts along the recorded path. A run that has pulled ahead
  // of the recording is at a later point of the path than its own tick count
  // suggests, and only this index tells how much of the path is left to cover.
  int win_start_index;
  int fallback_windows;

  tas_action_t actions[TAS_BEAM_MAX_ACTIONS];
  int action_count;

  ft_world *scratch;
  uint8_t *inputs;
  tas_node_t *cands;
  int cand_count;
  int cand_capacity;
  int parent_cursor;
  bool in_depth;
  bool window_open;

  uint8_t *out;
  int out_count;
  int out_capacity;

  int sims;
  int state; // 0 working, 1 finished, -1 failed
  char error[256];
  tas_beam_result_t result;
};

static bool tas_fail(tas_beam_run_t *run, const char *fmt, ...) {
  va_list args;
  va_start(args, fmt);
  vsnprintf(run->error, sizeof(run->error), fmt, args);
  va_end(args);
  run->state = -1;
  return false;
}

static const uint8_t *tas_ref_input(const tas_beam_run_t *run, int player, int index) {
  if (index < 0) index = 0;
  if (index >= run->ref_count) index = run->ref_count - 1;
  return run->ref_inputs + ((size_t)player * (size_t)run->ref_count + (size_t)index) * run->record_size;
}

// Distance to the recorded path and how far along it the point is, both in
// world units: the path is what "my route" means to the search.
//
// A track that comes back the way it went visits the same ground twice, and then
// the nearest point on the path is not enough to say where the tee is: both
// passes are equally near. `hint` -- where the branch was a tick ago -- settles
// it, because a tee continues from where it was and does not jump to the other
// pass.
static void tas_project(const tas_beam_run_t *run, ft_vec2 point, float hint, float *out_s, float *out_dist) {
  float best_d2 = 3.4e38f, best_s = 0.f;
  if (run->ref_count < 2) {
    *out_s = 0.f;
    *out_dist = 0.f;
    return;
  }
  int lo = run->project_lo;
  int hi = run->project_hi;
  if (lo < 0) lo = 0;
  if (hi > run->ref_count - 2) hi = run->ref_count - 2;
  if (hi < lo) {
    *out_s = run->cur_s;
    *out_dist = 0.f;
    return;
  }
  for (int i = lo; i <= hi; ++i) {
    const ft_vec2 a = run->ref_pos[i];
    const ft_vec2 b = run->ref_pos[i + 1];
    const float dx = b.x - a.x, dy = b.y - a.y;
    const float len2 = dx * dx + dy * dy;
    float t = 0.f;
    if (len2 > 0.f) {
      t = ((point.x - a.x) * dx + (point.y - a.y) * dy) / len2;
      if (t < 0.f) t = 0.f;
      if (t > 1.f) t = 1.f;
    }
    const float cx = a.x + dx * t, cy = a.y + dy * t;
    const float ex = point.x - cx, ey = point.y - cy;
    const float d2 = ex * ex + ey * ey;
    const float s = run->ref_s[i] + t * sqrtf(len2);
    // A path that visits the same ground twice makes two segments equally near,
    // and only there does the hint decide. Anywhere else the nearest segment is
    // the answer, so the tolerance has to stay far below a tick of movement.
    if (d2 < best_d2 - 1e-3f) {
      best_d2 = d2;
      best_s = s;
    } else if (d2 <= best_d2 + 1e-3f && fabsf(s - hint) < fabsf(best_s - hint)) {
      best_d2 = d2 < best_d2 ? d2 : best_d2;
      best_s = s;
    }
  }
  *out_s = best_s;
  *out_dist = sqrtf(best_d2);
}

static void tas_apply_action(const tas_beam_run_t *run, uint8_t *record, const tas_action_t *action) {
  const tas_api_t *api = run->api;
  if (action->mask & TAS_AXIS_DIRECTION) api->input_set(record, run->f_direction, action->direction);
  if (action->mask & TAS_AXIS_JUMP) api->input_set(record, run->f_jump, action->jump);
  if (action->mask & TAS_AXIS_HOOK) api->input_set(record, run->f_hook, action->hook);
  if (action->mask & TAS_AXIS_FIRE) api->input_set(record, run->f_fire, action->fire);
}

static void tas_fill_inputs(tas_beam_run_t *run, int tick, const tas_action_t *action) {
  const int index = tick - run->first_tick;
  for (int player = 0; player < run->players; ++player) {
    uint8_t *record = run->inputs + (size_t)player * run->record_size;
    memcpy(record, tas_ref_input(run, player, index), run->record_size);
    if (action && player == run->player) tas_apply_action(run, record, action);
  }
}

static bool tas_step(tas_beam_run_t *run, const ft_world *source, const tas_action_t *action, int tick, ft_world *dst) {
  run->api->copy_world(dst, source);
  tas_fill_inputs(run, tick, action);
  ++run->sims;
  return run->api->step_world(dst, run->inputs, (uint32_t)run->players);
}

static bool tas_read_track_input(tas_beam_run_t *run, int track, int tick, uint8_t *out) {
  int snippet_id = -1, offset = 0, available = 0;
  if (!run->api->find_snippet_at(track, tick, &snippet_id, &offset, &available)) return false;
  if (snippet_id < 0 || available <= 0) return false;
  return run->api->get_inputs(snippet_id, offset, 1, out, run->record_size);
}

static int tas_detect_world_shift(tas_beam_run_t *run) {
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

static void tas_build_actions(tas_beam_run_t *run, const tas_beam_params_t *p) {
  static const int directions[3] = {-1, 0, 1};
  static const int bits[2] = {0, 1};
  const int dir_count = p->vary_direction ? 3 : 1;
  const int jump_count = p->vary_jump ? 2 : 1;
  const int hook_count = p->vary_hook ? 2 : 1;
  const int fire_count = p->vary_fire ? 2 : 1;
  run->action_count = 0;
  for (int d = 0; d < dir_count; ++d)
    for (int j = 0; j < jump_count; ++j)
      for (int h = 0; h < hook_count; ++h)
        for (int f = 0; f < fire_count; ++f) {
          if (run->action_count >= TAS_BEAM_MAX_ACTIONS) return;
          tas_action_t action = {0};
          if (p->vary_direction) {
            action.direction = directions[d];
            action.mask |= TAS_AXIS_DIRECTION;
          }
          if (p->vary_jump) {
            action.jump = bits[j];
            action.mask |= TAS_AXIS_JUMP;
          }
          if (p->vary_hook) {
            action.hook = bits[h];
            action.mask |= TAS_AXIS_HOOK;
          }
          if (p->vary_fire) {
            action.fire = bits[f];
            action.mask |= TAS_AXIS_FIRE;
          }
          run->actions[run->action_count++] = action;
        }

  // Doing exactly what the recording did is always a candidate. Without it the
  // beam can be filled by shortcuts that all leave the recorded line, and the
  // one continuation that is known to work is never tried.
  if (run->action_count < TAS_BEAM_MAX_ACTIONS) {
    tas_action_t faithful = {0};
    run->actions[run->action_count++] = faithful;
  }
}

static bool tas_push_record(tas_beam_run_t *run, int tick, int action_index) {
  if (run->out_count >= run->out_capacity) return false;
  uint8_t *record = run->out + (size_t)run->out_count * run->record_size;
  memcpy(record, tas_ref_input(run, run->player, tick - run->first_tick), run->record_size);
  tas_apply_action(run, record, &run->actions[action_index]);
  ++run->out_count;
  return true;
}

// The recorded input for one tick, unchanged: what the fallback appends when a
// window cannot be resolved.
static bool tas_push_record_plain(tas_beam_run_t *run, int index) {
  if (run->out_count >= run->out_capacity) return false;
  uint8_t *record = run->out + (size_t)run->out_count * run->record_size;
  memcpy(record, tas_ref_input(run, run->player, index), run->record_size);
  ++run->out_count;
  return true;
}

static bool tas_push_candidate(tas_beam_run_t *run, const tas_node_t *candidate) {
  if (run->cand_count == run->cand_capacity) {
    const int capacity = run->cand_capacity ? run->cand_capacity * 2 : 256;
    tas_node_t *grown = (tas_node_t *)realloc(run->cands, (size_t)capacity * sizeof(*grown));
    if (!grown) return tas_fail(run, "out of memory while searching");
    run->cands = grown;
    run->cand_capacity = capacity;
  }
  run->cands[run->cand_count++] = *candidate;
  return true;
}

static int tas_compare_candidates(const void *lhs, const void *rhs) {
  const tas_node_t *a = (const tas_node_t *)lhs;
  const tas_node_t *b = (const tas_node_t *)rhs;
  if (a->score < b->score) return 1;
  if (a->score > b->score) return -1;
  return 0;
}

static bool tas_fall_back(tas_beam_run_t *run, const char *reason);

static void tas_destroy_worlds(const tas_beam_run_t *run, ft_world **worlds, int count) {
  for (int i = 0; i < count; ++i)
    if (worlds[i]) run->api->destroy_world(worlds[i]);
}

// The last tick of the recorded run that is at or before `s` along its own path.
// Rounding down matters: the input to continue with is the one *at* that tick, so
// rounding up would skip the tick that carries the run onto the target.
static int tas_ref_index_at_s(tas_beam_run_t *run, float s) {
  int low = run->index_floor;
  if (low < 0) low = 0;
  if (low > run->ref_count - 1) low = run->ref_count - 1;
  int high = run->ref_count - 1;
  while (low < high) {
    const int middle = (low + high + 1) / 2;
    if (run->ref_s[middle] <= s) low = middle;
    else high = middle - 1;
  }
  run->index_floor = low;
  return low;
}

static bool tas_select_window(tas_beam_run_t *run) {
  const tas_api_t *api = run->api;
  for (;;) {
    if (run->target_index >= run->target_count) {
      run->state = 1;
      return true;
    }
    run->win_tick = run->cur_tick;
    run->win_target_index = run->targets[run->target_index];
    run->win_target_s = run->ref_s[run->win_target_index];
    // Everything this window can touch: from where the run is to its target,
    // with a margin for the slack a window is allowed.
    if (run->win_target_index + 8 > run->project_hi) run->project_hi = run->win_target_index + 8;
    ft_player_view view = {.struct_size = sizeof view};
    float s = 0.f, dist = 0.f;
    if (run->world_count < 1 || !api->world_player_view(run->worlds[0], run->player, &view))
      return tas_fail(run, "the run's world could not be read");
    tas_project(run, view.position, run->cur_s, &s, &dist);
    run->cur_s = s;
    run->win_start_index = tas_ref_index_at_s(run, s);
    // Progress along the path only grows, so a window can never start behind the
    // target the previous one reached. Letting a projection pull it back would
    // lengthen the window and with it the whole run.
    if (run->target_index > 0 && run->win_start_index < run->targets[run->target_index - 1])
      run->win_start_index = run->targets[run->target_index - 1];
    if (run->index_floor < run->win_start_index) run->index_floor = run->win_start_index;
    run->project_lo = run->win_start_index > 8 ? run->win_start_index - 8 : 0;
    if (s >= run->win_target_s - 0.001f || run->win_start_index >= run->win_target_index) {
      // The recording gains no ground here (a freeze, or standing still), or the
      // window was already overtaken. Either way its ticks are spent the way the
      // recording spent them, so the run does not quietly lose time.
      if (run->win_target_index > run->win_start_index) {
        if (!tas_fall_back(run, NULL)) return false;
      } else {
        ++run->target_index;
      }
      continue;
    }
    // What is left of the path to cover, plus a couple of steps: the window may
    // have been reached a tick late, and asking for exactly the recorded length
    // would then make its target unreachable by construction.
    // A window may not spend more ticks than the recording spends on the same
    // stretch: arriving any later than the recording is not a gain but a loss, and
    // the beam would happily take it.
    run->max_depth = run->win_target_index - run->win_start_index;
    if (run->max_depth < 1) run->max_depth = 1;
    if (run->max_depth > TAS_BEAM_MAX_WINDOW) run->max_depth = TAS_BEAM_MAX_WINDOW;
    if (run->max_depth > run->alloc_depth) run->max_depth = run->alloc_depth;
    run->window_open = true;
    run->faithful_slot = 0;
    run->in_depth = false;
    run->depth = 0;
    run->parent_cursor = 0;
    run->cand_count = 0;
    return true;
  }
}

// Whether the search's own simulation reproduces the recording at all. Stepping
// a clone with the recorded inputs has to follow the recorded path; when it does
// not, something the search is not allowed to change -- another player's inputs,
// or an effect the host applies before stepping -- is not what made the run, and
// every score after that is measured against a run that never happened.
static void tas_probe_fidelity(tas_beam_run_t *run) {
  const int limit = run->ref_count - 1 < 200 ? run->ref_count - 1 : 200;
  if (limit < 1) return;
  ft_world *probe = run->api->clone_world(run->worlds[0]);
  if (!probe) return;

  float worst = 0.f;
  int worst_tick = run->first_tick;
  for (int i = 0; i < limit; ++i) {
    tas_fill_inputs(run, run->first_tick + i, NULL);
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
             "the search does not reproduce the recording: by tick %d the tee is %.0f units away from where the "
             "track has it. Another player's inputs, or an input effect, are not being applied.",
             worst_tick, worst);
    run->api->log(FT_LOG_WARN, "TAS Search", message);
  } else {
    snprintf(message, sizeof(message), "simulation matches the recording (worst gap %.2f units over %d ticks)", worst,
             limit);
    run->api->log(FT_LOG_INFO, "TAS Search", message);
  }
}

static bool tas_begin_depth(tas_beam_run_t *run) {
  run->in_depth = true;
  run->parent_cursor = 0;
  run->cand_count = 0;
  if (run->depth >= run->max_depth) return true;
  return true;
}

// The actions the best branch of the open window has taken so far, oldest first.
// The world in `worlds[0]` is the result of exactly these steps, so anything that
// has to give the window up still has to write them down.
static int tas_collect_path(const tas_beam_run_t *run, int *indices) {
  const int depths = run->depth;
  int idx = 0;
  for (int d = depths - 1; d >= 0; --d) {
    const tas_node_t *node = &run->layers[(size_t)d * run->layer_stride + idx];
    indices[d] = (int)node->action;
    idx = (int)node->parent;
  }
  return depths;
}

static bool tas_commit_arrival(tas_beam_run_t *run) {
  int indices[TAS_BEAM_MAX_WINDOW + 8];
  const int depths = tas_collect_path(run, indices);
  for (int d = 0; d < depths; ++d) {
    if (!tas_push_record(run, run->win_tick + d, indices[d]))
      return tas_fail(run, "the found run did not fit the output buffer");
  }
  const int reference = run->win_target_index - run->win_start_index;
  if (depths < reference) {
    char message[128];
    snprintf(message, sizeof(message), "window %d: %d ticks instead of %d", run->target_index + 1, depths, reference);
    run->api->log(FT_LOG_INFO, "TAS Search", message);
  }
  run->cur_s = run->cands[0].progress;
  run->faithful_slot = 0;
  // The best world of this depth becomes the front of the next window.
  tas_destroy_worlds(run, run->worlds + 1, run->world_count - 1);
  run->world_count = 1;
  run->cur_tick = run->win_tick + depths;
  run->depth = 0;
  run->in_depth = false;
  run->window_open = false;
  ++run->target_index;
  if (run->target_index >= run->target_count) {
    run->state = 1;
    return true;
  }
  return true;
}

// The recorded inputs reach this window's target by definition, since the target
// is where they took the run. Falling back to them keeps a window the search
// cannot resolve from costing anything more than the chance it had.
static bool tas_fall_back(tas_beam_run_t *run, const char *reason) {
  if (reason) {
    char message[192];
    snprintf(message, sizeof(message), "window %d: %s; kept the recorded inputs", run->target_index + 1, reason);
    run->api->log(FT_LOG_WARN, "TAS Search", message);
    ++run->fallback_windows;
  }

  // Steps the beam already took in this window are kept: they are in the world it
  // holds, and dropping them would leave the run shorter than the state it ends
  // in. Only the rest of the window falls back on the recording.
  int indices[TAS_BEAM_MAX_WINDOW + 8];
  const int spent = tas_collect_path(run, indices);
  for (int d = 0; d < spent && run->out_count < run->out_capacity; ++d) {
    if (!tas_push_record(run, run->win_tick + d, indices[d])) break;
  }

  // The inputs to copy start where the run is along the recorded path, not at its
  // own tick count: a run that pulled ahead is further along the path than the
  // ticks it has spent.
  ft_player_view here = {.struct_size = sizeof here};
  float s = 0.f, dist = 0.f;
  int from = run->win_start_index;
  if (run->world_count >= 1 && run->api->world_player_view(run->worlds[0], run->player, &here)) {
    tas_project(run, here.position, run->cur_s, &s, &dist);
    from = tas_ref_index_at_s(run, s);
  }
  // A point can be near an earlier stretch of a track that runs over itself, and
  // then that stretch would be replayed on top of the window. The window starts
  // where it started, whatever the projection makes of the spot it ended on.
  if (from < run->win_start_index) from = run->win_start_index;
  int to = run->win_target_index;
  if (to > run->ref_count - 1) to = run->ref_count - 1;
  if (to < from) to = from;

  // The recorded inputs are copied a tick at a time, and the window ends the
  // moment its target is reached: the run is usually ahead of the recording by
  // then, so insisting on the whole span would throw that lead away.
  // A window may cost the recording it covers and not one tick more: the steps the
  // beam already took are written first, so only what is left of that is replayed
  // on top of them. Without this the recording would be added to the steps
  // instead of continuing from them, and a window could end up twice as long.
  const int span = run->win_target_index - run->win_start_index;
  int budget = (span > 0 ? span : 0) - spent;
  if (budget < 0) budget = 0;
  int pushed = spent;
  for (int i = from; i < to && pushed - spent < budget; ++i) {
    if (run->out_count + 1 >= run->out_capacity) break;
    if (!tas_push_record_plain(run, i)) break;
    run->api->copy_world(run->scratch, run->worlds[0]);
    tas_fill_inputs(run, run->first_tick + i, NULL);
    ++run->sims;
    if (!run->api->step_world(run->scratch, run->inputs, (uint32_t)run->players))
      return tas_fail(run, "the host refused a step while reusing the recorded inputs");
    run->api->copy_world(run->worlds[0], run->scratch);
    ++pushed;
    ft_player_view view = {.struct_size = sizeof view};
    if (!run->api->world_player_view(run->worlds[0], run->player, &view)) continue;
    float s = 0.f, dist = 0.f;
    tas_project(run, view.position, run->cur_s, &s, &dist);
    if (s >= run->win_target_s - 0.001f) break;
  }

  run->cur_s = s;
  run->faithful_slot = 0;
  tas_destroy_worlds(run, run->worlds + 1, run->world_count - 1);
  run->world_count = 1;
  // The front of the run moves by the ticks actually spent, which is its own
  // count and not the recorded path's.
  run->cur_tick = run->win_tick + pushed;
  run->depth = 0;
  run->in_depth = false;
  run->window_open = false;
  ++run->target_index;
  if (run->target_index >= run->target_count) run->state = 1;
  return true;
}

static bool tas_finish_depth(tas_beam_run_t *run) {
  if (run->cand_count <= 0) return tas_fall_back(run, "every branch was pruned (corridor too narrow)");
  qsort(run->cands, (size_t)run->cand_count, sizeof(*run->cands), tas_compare_candidates);

  int keep = run->cand_count;
  if (keep > run->p.beam) keep = run->p.beam;
  if (keep > run->layer_stride) keep = run->layer_stride;

  int *sel = (int *)malloc((size_t)keep * sizeof(*sel));
  int *per_parent = (int *)calloc((size_t)run->world_count, sizeof(*per_parent));
  if (!sel || !per_parent) {
    free(sel);
    free(per_parent);
    return tas_fail(run, "out of memory while keeping branches");
  }

  // The recorded chain is the child of last depth's recorded branch -- following
  // the best faithful child of some other parent would only look like it.
  int faithful_index = -1;
  const int want_parent = run->faithful_slot;
  for (int i = 0; i < run->cand_count && faithful_index < 0; ++i)
    if (run->cands[i].faithful && run->cands[i].parent == want_parent) faithful_index = i;
  if (faithful_index < 0) {
    // Its parent left the corridor, so this window's recorded line is gone; take
    // the best faithful child there is and restart the chain from it.
    for (int i = 0; i < run->cand_count && faithful_index < 0; ++i)
      if (run->cands[i].faithful) faithful_index = i;
  }

  int chosen = 0;
  for (int i = 0; i < run->cand_count && chosen < keep; ++i) {
    const tas_node_t *candidate = &run->cands[i];
    if (candidate->parent < 0 || candidate->parent >= run->world_count) continue;
    if (per_parent[candidate->parent] >= TAS_BEAM_PER_PARENT) continue;
    ++per_parent[candidate->parent];
    sel[chosen++] = i;
  }
  free(per_parent);

  // The recorded line must survive every depth: it is what makes "never slower
  // than the recording" true, and losing it is how a beam strands itself on
  // shortcuts that never arrive.
  if (faithful_index >= 0) {
    int slot = -1;
    for (int i = 0; i < chosen && slot < 0; ++i)
      if (sel[i] == faithful_index) slot = i;
    if (slot < 0) {
      if (chosen < keep) {
        slot = chosen;
        sel[chosen++] = faithful_index;
      } else {
        slot = chosen - 1;
        sel[slot] = faithful_index;
      }
    }
    run->faithful_slot = slot;
  } else {
    run->faithful_slot = -1;
  }
  if (chosen <= 0) {
    free(sel);
    return tas_fall_back(run, "every branch was pruned (corridor too narrow)");
  }

  const int tick = run->win_tick + run->depth;
  for (int i = 0; i < chosen; ++i)
    run->layers[(size_t)run->depth * run->layer_stride + i] = run->cands[sel[i]];
  run->layer_count[run->depth] = chosen;

  ft_world **next = (ft_world **)calloc((size_t)chosen, sizeof(*next));
  if (!next) {
    free(sel);
    return tas_fail(run, "out of memory while keeping branches");
  }
  for (int i = 0; i < chosen; ++i) {
    const tas_node_t *candidate = &run->cands[sel[i]];
    if (!tas_step(run, run->worlds[candidate->parent], &run->actions[candidate->action], tick, run->scratch)) {
      tas_destroy_worlds(run, next, i);
      free(next);
      free(sel);
      return tas_fail(run, "the host refused a step while rebuilding the beam");
    }
    next[i] = run->api->clone_world(run->scratch);
    if (!next[i]) {
      tas_destroy_worlds(run, next, i);
      free(next);
      free(sel);
      return tas_fail(run, "out of memory while cloning a branch");
    }
  }

  const float best_progress = run->cands[sel[0]].progress;
  free(sel);

  tas_destroy_worlds(run, run->worlds, run->world_count);
  free(run->worlds);
  run->worlds = next;
  run->world_count = chosen;

  ++run->depth;
  run->in_depth = false;

  if (best_progress >= run->win_target_s - 0.001f) return tas_commit_arrival(run);
  if (run->depth >= run->max_depth)
    return tas_fall_back(run, "the run could not reach the target in the ticks allowed");
  return true;
}

static int tas_advance(tas_beam_run_t *run, double budget_seconds) {
  const double deadline = budget_seconds > 0.0 ? run->api->get_time() + budget_seconds : 0.0;
  for (;;) {
    if (run->state != 0) return run->state == 1 ? 1 : -1;
    if (!run->window_open && !tas_select_window(run)) return -1;
    if (run->state != 0) return run->state == 1 ? 1 : -1;
    if (!run->in_depth && !tas_begin_depth(run)) return -1;

    const int tick = run->win_tick + run->depth;
    while (run->parent_cursor < run->world_count) {
      const int parent = run->parent_cursor;
      const ft_world *source = run->worlds[parent];
      for (int ai = 0; ai < run->action_count; ++ai) {
        if (!tas_step(run, source, &run->actions[ai], tick, run->scratch)) continue;
        ft_player_view view = {.struct_size = sizeof view};
        if (!run->api->world_player_view(run->scratch, run->player, &view)) continue;
        if ((view.flags & FT_PLAYER_ALIVE) == 0) continue;
        float s = 0.f, dist = 0.f;
        const float hint = run->depth > 0 ? run->layers[(size_t)(run->depth - 1) * run->layer_stride + parent].progress
                                          : run->cur_s;
        tas_project(run, view.position, hint, &s, &dist);
        // The corridor is a leash, not a wall: drifting off the recorded path
        // costs score rather than being forbidden, because a branch that takes
        // a different line can still be the faster one. Only a generous multiple
        // of it is refused, to keep the beam on the level it belongs to.
        if (dist > run->p.corridor * 8.f) continue;
        tas_node_t candidate;
        candidate.score = s - run->p.deviation_penalty * dist;
        candidate.progress = s;
        candidate.parent = parent;
        candidate.action = ai;
        candidate.faithful = run->actions[ai].mask == 0;
        if (!tas_push_candidate(run, &candidate)) return -1;
      }
      ++run->parent_cursor;
      if (deadline > 0.0 && run->api->get_time() >= deadline) return 0;
    }

    if (!tas_finish_depth(run)) return -1;
    if (run->state == 1) return 1;
    if (deadline > 0.0 && run->api->get_time() >= deadline) return 0;
  }
}

tas_beam_run_t *tas_beam_begin(const tas_api_t *api, int track, int start_tick, const tas_beam_params_t *params,
                               char *error, size_t error_size) {
  if (error && error_size) error[0] = '\0';
  if (!api || !params) return NULL;
  tas_beam_run_t *run = (tas_beam_run_t *)calloc(1, sizeof(*run));
  if (!run) return NULL;
  run->api = api;
  run->p = *params;
  run->track = track;
  if (run->p.window < 1) run->p.window = 1;
  if (run->p.window > TAS_BEAM_MAX_WINDOW) run->p.window = TAS_BEAM_MAX_WINDOW;
  if (run->p.beam < 1) run->p.beam = 1;
  if (run->p.beam > TAS_BEAM_MAX_BEAM) run->p.beam = TAS_BEAM_MAX_BEAM;
  if (!(run->p.corridor > 0.f)) run->p.corridor = 1.f;
  if (run->p.deviation_penalty < 0.f) run->p.deviation_penalty = 0.f;
  run->record_size = api->input_record_size();
  run->first_tick = start_tick;
  // The front of the run found so far starts where the search does; the recorded
  // inputs are indexed from here, not from the start of the track.
  run->cur_tick = start_tick;

  bool ok = true;
  if (track < 0) {
    tas_fail(run, "no track selected");
    ok = false;
  }
  if (ok && run->record_size == 0) {
    tas_fail(run, "the active game describes no input records");
    ok = false;
  }

  if (ok) {
    run->group = -1;
    run->player = api->get_track_player(track, &run->group);
    if (run->player < 0 || run->group < 0) {
      tas_fail(run, "the selected track is not part of a simulated group");
      ok = false;
    }
  }

  const char *ids[4] = {"direction", "jump", "hook", "fire"};
  int fields[4] = {-1, -1, -1, -1};
  if (ok) {
    for (int i = 0; i < 4; ++i) {
      fields[i] = api->input_field_index(ids[i]);
      if (fields[i] < 0 && ((i == 0 && run->p.vary_direction) || (i == 1 && run->p.vary_jump) ||
                            (i == 2 && run->p.vary_hook) || (i == 3 && run->p.vary_fire))) {
        tas_fail(run, "this game has no '%s' input field", ids[i]);
        ok = false;
        break;
      }
    }
    run->f_direction = fields[0];
    run->f_jump = fields[1];
    run->f_hook = fields[2];
    run->f_fire = fields[3];
    run->f_target = api->input_field_index("target");
  }

  if (ok) {
    run->last_tick = api->get_track_last_tick(track);
    if (run->last_tick < run->first_tick) {
      tas_fail(run, "the track has no input from tick %d on", run->first_tick);
      ok = false;
    }
  }

  if (ok) {
    run->world_shift = tas_detect_world_shift(run);
    ft_world *probe = api->get_track_world_state_at(track, run->first_tick + run->world_shift);
    if (!probe) {
      tas_fail(run, "the host could not give the world at tick %d", run->first_tick);
      ok = false;
    } else {
      run->players = api->world_player_count(probe);
      api->destroy_world(probe);
      if (run->players < 1) {
        tas_fail(run, "the group's world has no players");
        ok = false;
      }
    }
  }

  if (ok) {
    run->ref_count = run->last_tick - run->first_tick + 1;
    run->ref_s = (float *)calloc((size_t)run->ref_count, sizeof(*run->ref_s));
    run->ref_pos = (ft_vec2 *)calloc((size_t)run->ref_count, sizeof(*run->ref_pos));
    run->ref_inputs = (uint8_t *)calloc((size_t)run->ref_count * (size_t)run->players, run->record_size);
    run->inputs = (uint8_t *)calloc((size_t)run->players, run->record_size);
    if (!run->ref_s || !run->ref_pos || !run->ref_inputs || !run->inputs) {
      tas_fail(run, "out of memory");
      ok = false;
    }
  }

  if (ok) {
    for (int i = 0; i < run->ref_count; ++i) {
      if (!api->get_track_position_at(track, run->first_tick + i, &run->ref_pos[i])) {
        tas_fail(run, "the host could not give the path at tick %d", run->first_tick + i);
        ok = false;
        break;
      }
      if (i > 0) {
        const float dx = run->ref_pos[i].x - run->ref_pos[i - 1].x;
        const float dy = run->ref_pos[i].y - run->ref_pos[i - 1].y;
        run->ref_s[i] = run->ref_s[i - 1] + sqrtf(dx * dx + dy * dy);
      }
    }
  }

  if (ok) {
    for (int player = 0; player < run->players; ++player) {
      const int player_track = player == run->player ? track : api->get_group_track(run->group, player);
      uint8_t *base = run->ref_inputs + (size_t)player * (size_t)run->ref_count * run->record_size;
      uint8_t *latest = (uint8_t *)malloc(run->record_size);
      if (!latest) {
        tas_fail(run, "out of memory");
        ok = false;
        break;
      }
      api->input_default(latest);
      int missing = 0;
      for (int i = 0; i < run->ref_count; ++i) {
        uint8_t *record = base + (size_t)i * run->record_size;
        const int tick = run->first_tick + i;
        if (player_track >= 0 && tas_read_track_input(run, player_track, tick, record)) {
          memcpy(latest, record, run->record_size);
        } else {
          memcpy(record, latest, run->record_size);
          ++missing;
        }
      }
      free(latest);
      if (player == run->player && missing > 0) {
        char message[160];
        snprintf(message, sizeof(message), "%d of %d ticks had no authored input and were filled in", missing,
                 run->ref_count);
        api->log(FT_LOG_WARN, "TAS Search", message);
      }
    }
  }

  if (ok) {
    const int span = run->ref_count;
    int windows = (span + run->p.window - 1) / run->p.window;
    if (windows < 1) windows = 1;
    if (run->p.targets > 0 && run->p.targets < windows) windows = run->p.targets;
    run->target_count = windows;
    run->targets = (int *)calloc((size_t)windows, sizeof(*run->targets));
    run->layer_stride = run->p.beam;
    run->alloc_depth = run->p.window + 2;
    run->layers =
        (tas_node_t *)calloc((size_t)run->alloc_depth * (size_t)run->layer_stride, sizeof(*run->layers));
    run->layer_count = (int *)calloc((size_t)run->alloc_depth, sizeof(*run->layer_count));
    // A window may spend up to two ticks more than the recording does on the
    // same stretch before giving that stretch back to the recorded inputs, so
    // the buffer has room for the slack of every window.
    run->out_capacity = span + 2 * windows + 64;
    run->out = (uint8_t *)calloc((size_t)run->out_capacity, run->record_size);
    if (!run->targets || !run->layers || !run->layer_count || !run->out) {
      tas_fail(run, "out of memory");
      ok = false;
    } else {
      for (int i = 0; i < windows; ++i) {
        int index = (i + 1) * run->p.window;
        if (index > run->ref_count - 1) index = run->ref_count - 1;
        run->targets[i] = index;
      }
    }
  }

  if (ok) {
    tas_build_actions(run, &run->p);
    ft_world *start = api->get_track_world_state_at(track, run->first_tick + run->world_shift);
    if (!start) {
      tas_fail(run, "the host could not give the starting world");
      ok = false;
    } else {
      run->worlds = (ft_world **)calloc(1, sizeof(*run->worlds));
      run->scratch = api->clone_world(start);
      if (!run->worlds || !run->scratch) {
        tas_fail(run, "out of memory");
        ok = false;
      } else {
        run->worlds[0] = start;
        run->world_count = 1;
        start = NULL;
      }
      if (start) api->destroy_world(start);
    }
  }

  if (ok) tas_probe_fidelity(run);

  // The search changes one tee. Nobody else's inputs are touched, and a group
  // made from its result holds that tee alone, so a run authored by two people
  // comes back as a re-timing of one of them.
  if (ok && run->players > 1) {
    char message[192];
    snprintf(message, sizeof(message),
             "%d players: only this tee is searched, the others keep their recorded inputs", run->players);
    api->log(FT_LOG_WARN, "TAS Search", message);
  }

  if (!ok) {
    if (error && error_size) snprintf(error, error_size, "%s", run->error);
    tas_beam_destroy(run);
    return NULL;
  }
  run->state = 0;
  return run;
}

int tas_beam_step(tas_beam_run_t *run, double budget_seconds) {
  if (!run) return -1;
  if (run->state != 0) return run->state == 1 ? 1 : -1;
  const int status = tas_advance(run, budget_seconds);
  if (status == 1) {
    // The tick the records belong to. The world they were stepped from is the one
    // the host reports for this tick, whatever shift was needed to find it.
    run->result.start_tick = run->first_tick;
    run->result.ticks = run->out_count;
    // What the recorded run spends reaching the last target, so that a result
    // is compared with the stretch of the run it replaces, not the whole track.
    run->result.reference_ticks = run->targets[run->target_count - 1];
    run->result.sims = run->sims;
    run->result.windows = run->target_index;
    run->result.players = run->players;
    run->result.degraded = run->fallback_windows > 0;
  }
  return status;
}

bool tas_beam_done(const tas_beam_run_t *run) { return run && run->state == 1; }

const char *tas_beam_error(const tas_beam_run_t *run) { return run ? run->error : "no run"; }

float tas_beam_progress(const tas_beam_run_t *run) {
  if (!run || run->target_count <= 0) return 0.f;
  float within = run->max_depth > 0 ? (float)run->depth / (float)run->max_depth : 0.f;
  return ((float)run->target_index + within) / (float)run->target_count;
}

bool tas_beam_result(const tas_beam_run_t *run, tas_beam_result_t *out) {
  if (!run || !out || run->state != 1) return false;
  *out = run->result;
  return true;
}

const void *tas_beam_records(const tas_beam_run_t *run, int *count) {
  if (!run || run->state != 1) {
    if (count) *count = 0;
    return NULL;
  }
  if (count) *count = run->out_count;
  return run->out;
}

void tas_beam_destroy(tas_beam_run_t *run) {
  if (!run) return;
  if (run->worlds) {
    tas_destroy_worlds(run, run->worlds, run->world_count);
    free(run->worlds);
  }
  if (run->scratch) run->api->destroy_world(run->scratch);
  free(run->cands);
  free(run->layers);
  free(run->layer_count);
  free(run->targets);
  free(run->ref_s);
  free(run->ref_pos);
  free(run->ref_inputs);
  free(run->inputs);
  free(run->out);
  free(run);
}
