#include <float.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include <include_cimgui.h>

#include "plugin_api.h"
#include "tas_beam.h"
#include "tas_evo.h"

// The engines hold one world per branch, so a window and a beam that are both huge
// multiply into memory; this is the window the engines accept.
#define TAS_SEARCH_MAX_WINDOW 1000
#define TAS_LOG_LINES 6
#define TAS_LOG_CHARS 256

typedef struct tas_state_t {
  const tas_api_t *api;
  const tas_context_t *context;
  bool show_window;
  bool busy;
  bool export_result;
  bool single_window;
  int start_tick;
  // How many ticks to cover from the start tick; 0 for everything left in the run.
  int length_ticks;
  // Boundaries the run is cut into. Searching one segment improves that segment
  // alone, and the run after it moves along with it.
  int marks[64];
  int mark_count;
  int segment;
  // The track the running search was started from, so its result lands in a
  // group that begins where that track's group does.
  int source_track;
  // Which track to search: the timeline's selection, or one picked here by number.
  bool follow_selection;
  int track_choice;
  // 0 = beam, 1 = genetic, 2 = monte carlo
  int engine;
  tas_beam_params_t params;
  tas_beam_run_t *run;
  tas_evo_params_t evo;
  tas_evo_run_t *evo_run;
  char status[TAS_LOG_CHARS];
  char lines[TAS_LOG_LINES][TAS_LOG_CHARS];
  int line_count;
} tas_state_t;

static tas_state_t *g_state;

static void tas_log(tas_state_t *state, const char *text) {
  if (!state) return;
  if (state->line_count < TAS_LOG_LINES) {
    snprintf(state->lines[state->line_count++], TAS_LOG_CHARS, "%s", text);
  } else {
    memmove(state->lines[0], state->lines[1], (size_t)(TAS_LOG_LINES - 1) * TAS_LOG_CHARS);
    snprintf(state->lines[TAS_LOG_LINES - 1], TAS_LOG_CHARS, "%s", text);
  }
  state->api->log(FT_LOG_INFO, "TAS Search", text);
}

// Where the selected segment starts and how long it is, straight from the marks.
static void tas_segment_bounds(const tas_state_t *state, int *out_start, int *out_length) {
  int start = state->start_tick;
  int end = -1;
  if (state->mark_count > 0) {
    int segment = state->segment;
    if (segment < 0) segment = 0;
    if (segment > state->mark_count) segment = state->mark_count;
    if (segment < state->mark_count) start = state->marks[segment];
    end = segment + 1 < state->mark_count ? state->marks[segment + 1] : -1;
  }
  if (out_start) *out_start = start;
  if (out_length) *out_length = end >= 0 && end > start ? end - start : 0;
}

static void tas_mark_playhead(tas_state_t *state) {
  const int tick = state->api->get_current_tick();
  if (tick < 0) return;
  for (int i = 0; i < state->mark_count; ++i)
    if (state->marks[i] == tick) return;
  if (state->mark_count >= (int)(sizeof(state->marks) / sizeof(state->marks[0]))) return;
  int at = state->mark_count;
  while (at > 0 && state->marks[at - 1] > tick) {
    state->marks[at] = state->marks[at - 1];
    --at;
  }
  state->marks[at] = tick;
  ++state->mark_count;
}

static int tas_pick_track(const tas_state_t *state) {
  const int count = state->api->get_track_count();
  if (state->follow_selection || count <= 0) return state->api->get_selected_track();
  if (state->track_choice < 0) return 0;
  if (state->track_choice >= count) return count - 1;
  return state->track_choice;
}

static void tas_reset_run(tas_state_t *state) {
  if (state->run) {
    tas_beam_destroy(state->run);
    state->run = NULL;
  }
  if (state->evo_run) {
    tas_evo_destroy(state->evo_run);
    state->evo_run = NULL;
  }
  state->busy = false;
}

static bool tas_using_evo(const tas_state_t *state) { return state->engine != 0; }

// How many windows the settings ask for: 0 means "to the end of the run".
static int tas_window_count(const tas_state_t *state) {
  if (state->single_window) return 1;
  if (state->length_ticks <= 0) return 0;
  const int window = state->params.window > 0 ? state->params.window : 1;
  return (state->length_ticks + window - 1) / window;
}

// One interface over the two search engines, so the window and the export do not
// have to care which one is running.
static bool tas_run_ready(const tas_state_t *state) {
  return tas_using_evo(state) ? state->evo_run != NULL : state->run != NULL;
}
static int tas_run_step(tas_state_t *state, double budget) {
  if (tas_using_evo(state)) return tas_evo_step(state->evo_run, budget);
  return tas_beam_step(state->run, budget);
}
static const char *tas_run_error(const tas_state_t *state) {
  return tas_using_evo(state) ? tas_evo_error(state->evo_run) : tas_beam_error(state->run);
}
static float tas_run_progress(const tas_state_t *state) {
  return tas_using_evo(state) ? tas_evo_progress(state->evo_run) : tas_beam_progress(state->run);
}
static bool tas_run_summary(const tas_state_t *state, int *ticks, int *reference, int *sims, int *start_tick,
                            int *players, bool *degraded) {
  if (tas_using_evo(state)) {
    tas_evo_result_t result;
    if (!state->evo_run || !tas_evo_result(state->evo_run, &result)) return false;
    if (ticks) *ticks = result.ticks;
    if (reference) *reference = result.reference_ticks;
    if (sims) *sims = result.sims;
    if (start_tick) *start_tick = result.start_tick;
    if (players) *players = result.players;
    if (degraded) *degraded = result.degraded;
    return true;
  }
  tas_beam_result_t result;
  if (!state->run || !tas_beam_result(state->run, &result)) return false;
  if (ticks) *ticks = result.ticks;
  if (reference) *reference = result.reference_ticks;
  if (sims) *sims = result.sims;
  if (start_tick) *start_tick = result.start_tick;
  if (players) *players = result.players;
  if (degraded) *degraded = result.degraded;
  return true;
}

static const void *tas_run_records(const tas_state_t *state, int *count) {
  return tas_using_evo(state) ? tas_evo_records(state->evo_run, count) : tas_beam_records(state->run, count);
}

static bool tas_read_record(tas_state_t *state, int track, int tick, void *out, size_t stride) {
  int snippet = -1, offset = 0, available = 0;
  state->api->input_default(out);
  if (!state->api->find_snippet_at(track, tick, &snippet, &offset, &available) || snippet < 0 || available <= 0)
    return false;
  return state->api->get_inputs(snippet, offset, 1, out, stride);
}

static bool tas_export(tas_state_t *state) {
  if (!tas_run_ready(state)) return false;
  int ticks = 0, reference = 0, sims = 0, start_tick = 0, players = 0;
  bool degraded = false;
  if (!tas_run_summary(state, &ticks, &reference, &sims, &start_tick, &players, &degraded)) return false;
  int count = 0;
  const void *records = tas_run_records(state, &count);
  if (!records || count <= 0) return false;

  const size_t stride = state->api->input_record_size();
  const int track = state->source_track;
  // The project may have changed under a finished search; a stale track index
  // would copy a starting state off somebody else's track.
  if (track < 0 || track >= state->api->get_track_count()) {
    tas_log(state, "could not export: the search's track is gone, run it again");
    return false;
  }

  // The group plays the whole run, not just the searched part: the recording up to
  // the segment, the found ticks, then the rest of the recording. That is what lets
  // the next segment start from the state this one ends in.
  const int last_tick = state->api->get_track_last_tick(track);
  const int head = start_tick > 0 ? start_tick : 0;
  const int tail_from = start_tick + reference;
  const int tail = tail_from <= last_tick ? last_tick + 1 - tail_from : 0;
  const int total = head + count + tail;
  uint8_t *buffer = (uint8_t *)calloc((size_t)total, stride);
  if (!buffer) {
    tas_log(state, "could not export the found run: out of memory");
    return false;
  }
  for (int i = 0; i < head; ++i) {
    uint8_t *slot = buffer + (size_t)i * stride;
    // A tick with nothing authored holds the last one, which is what the timeline
    // itself does.
    if (!tas_read_record(state, track, i, slot, stride) && i > 0) memcpy(slot, slot - stride, stride);
  }
  memcpy(buffer + (size_t)head * stride, records, (size_t)count * stride);
  for (int i = 0; i < tail; ++i) {
    uint8_t *slot = buffer + (size_t)(head + count + i) * stride;
    if (!tas_read_record(state, track, tail_from + i, slot, stride) && (head + count + i) > 0)
      memcpy(slot, slot - stride, stride);
  }

  char name[64];
  const char *who = state->engine == 1 ? "gen" : (state->engine == 2 ? "mc" : "beam");
  snprintf(name, sizeof(name), "TAS %s %d", who, total);
  const int group = state->api->do_export_run_to_group_like(name, track, 0, total, buffer, stride);
  free(buffer);
  if (group < 0) {
    tas_log(state, "could not export the found run to a group");
    return false;
  }

  char line[TAS_LOG_CHARS];
  snprintf(line, sizeof(line), "exported: group %d, %d ticks instead of %d, the segment took %d instead of %d", group,
           total, last_tick + 1, count, reference);
  tas_log(state, line);
  if (players > 1) {
    snprintf(line, sizeof(line), "note: the group holds this tee only; the other %d kept their recorded inputs",
             players - 1);
    tas_log(state, line);
  }

  // Carry on from the new run: the next segment has to start where this one now
  // ends, so the search flips to the fresh track and the marks move with it.
  int group_of_track = -1;
  const int player = state->api->get_track_player(track, &group_of_track);
  const int next_track = player >= 0 && group_of_track >= 0 ? state->api->get_group_track(group_of_track, player) : -1;
  if (next_track >= 0) {
    state->follow_selection = false;
    state->track_choice = next_track;
    state->source_track = next_track;
    const int delta = count - reference;
    if (delta != 0) {
      for (int i = 0; i < state->mark_count; ++i)
        if (state->marks[i] >= tail_from) state->marks[i] += delta;
    }
    snprintf(line, sizeof(line), "now searching track %d; the segment after this one starts where it ends", next_track);
    tas_log(state, line);
  }
  return true;
}

static void tas_begin(tas_state_t *state) {
  tas_reset_run(state);
  char error[256];
  state->source_track = tas_pick_track(state);
  {
    const char *who = state->engine == 1 ? "genetic" : (state->engine == 2 ? "monte carlo" : "beam");
    const int last_tick = state->api->get_track_last_tick(state->source_track);
    const int available = last_tick > state->start_tick ? last_tick - state->start_tick : 0;
    const int asked = state->length_ticks > 0 ? state->length_ticks : available;
    char plan[TAS_LOG_CHARS];
    // A search cannot cover more than the track has: saying how much that is saves
    // wondering why 400 ticks of settings produced 120 ticks of result.
    if (available > 0 && asked > available)
      snprintf(plan, sizeof(plan),
               "searching %s: %d ticks asked, but track %d is recorded to tick %d -- %d ticks to search", who, asked,
               state->source_track, last_tick, available);
    else
      snprintf(plan, sizeof(plan), "searching %s: %d ticks from tick %d", who, asked, state->start_tick);
    tas_log(state, plan);
  }
  if (tas_using_evo(state)) {
    tas_evo_params_t evo = state->evo;
    evo.window = state->params.window;
    evo.population = state->params.beam;
    evo.corridor = state->params.corridor;
    evo.deviation_penalty = state->params.deviation_penalty;
    evo.vary_direction = state->params.vary_direction;
    evo.vary_jump = state->params.vary_jump;
    evo.vary_hook = state->params.vary_hook;
    evo.vary_fire = state->params.vary_fire;
    evo.targets = tas_window_count(state);
    {
      int start = 0, length = 0;
      tas_segment_bounds(state, &start, &length);
      state->start_tick = start;
      if (length > 0) state->length_ticks = length;
    }
    evo.mode = state->engine == 2 ? TAS_EVO_MODE_MONTE_CARLO : TAS_EVO_MODE_GENETIC;
    state->evo = evo;
    state->evo_run = tas_evo_begin(state->api, state->source_track, state->start_tick, &evo, error, sizeof(error));
    if (!state->evo_run) {
      snprintf(state->status, sizeof(state->status), "%s", error);
      tas_log(state, error);
      return;
    }
    state->busy = true;
    snprintf(state->status, sizeof(state->status), "searching...");
    return;
  }
  {
    int start = 0, length = 0;
    tas_segment_bounds(state, &start, &length);
    state->start_tick = start;
    if (length > 0) state->length_ticks = length;
  }
  tas_beam_params_t params = state->params;
  params.targets = tas_window_count(state);
  state->run = tas_beam_begin(state->api, state->source_track, state->start_tick, &params, error, sizeof(error));
  if (!state->run) {
    snprintf(state->status, sizeof(state->status), "%s", error);
    tas_log(state, error);
    return;
  }
  state->busy = true;
  snprintf(state->status, sizeof(state->status), "searching...");
}

static void tas_tick(tas_state_t *state) {
  if (!tas_run_ready(state) || !state->busy) return;
  const int status = tas_run_step(state, 0.010);
  if (status == 0) return;
  state->busy = false;
  if (status < 0) {
    snprintf(state->status, sizeof(state->status), "failed: %s", tas_run_error(state));
    tas_log(state, tas_run_error(state));
    return;
  }
  int ticks = 0, reference = 0, sims = 0, start_tick = 0, players = 0;
  bool degraded = false;
  if (!tas_run_summary(state, &ticks, &reference, &sims, &start_tick, &players, &degraded)) return;
  char line[TAS_LOG_CHARS];
  snprintf(line, sizeof(line), "done: %d ticks instead of %d (%d sims)", ticks, reference, sims);
  tas_log(state, line);
  snprintf(state->status, sizeof(state->status), "%s", line);

  // A run that is not shorter is not a result: the recording already is one. That
  // is the only case where no track is made.
  if (ticks >= reference) {
    tas_log(state, "no gain: nothing shorter was found here, no new track was made");
    return;
  }
  // A run with a window the search gave up on is a lead rather than a found
  // shortcut, but it is still a run of its own: it goes into its own track so it
  // can be looked at, and the log says what to expect from it.
  if (degraded)
    tas_log(state, "note: a window was left as recorded, so this run is a lead -- check where it ends before using it");
  if (state->export_result) tas_export(state);
}

static void tas_draw_window(tas_state_t *state) {
  if (!state->show_window) return;
  if (igBegin("TAS Search", &state->show_window, ImGuiWindowFlags_None)) {
    const int track = state->api->get_selected_track();
    if (track < 0) {
      igTextDisabled("Select a track to search.");
    } else {
      const int last_tick = state->api->get_track_last_tick(track);
      igText("Track %d, playhead %d, recorded to tick %d", track, state->api->get_current_tick(), last_tick);
      if (last_tick <= state->start_tick)
        igTextDisabled("This track has no input from the start tick on: pick another track in the timeline.");
      else
        igTextDisabled("Ticks are the track's own, as in its snippets.");
      igSeparator();

      igBeginDisabled(state->busy);
      igCheckbox("Search the track selected in the timeline", &state->follow_selection);
      if (!state->follow_selection) {
        const int count = state->api->get_track_count();
        igInputInt("Track", &state->track_choice, 1, 1, ImGuiInputTextFlags_None);
        if (state->track_choice < 0) state->track_choice = 0;
        if (state->track_choice > count - 1) state->track_choice = count > 0 ? count - 1 : 0;
      }
      {
        char lengths[192];
        int used = 0;
        lengths[0] = '\0';
        const int count = state->api->get_track_count();
        for (int i = 0; i < count && i < 8 && used < (int)sizeof(lengths) - 24; ++i)
          used += snprintf(lengths + used, sizeof(lengths) - (size_t)used, "%s%d: %d ticks", i ? ", " : "", i,
                           state->api->get_track_last_tick(i));
        if (lengths[0]) igTextDisabled("%s", lengths);
      }

      // Segments: mark where one ends and the next begins, then improve them one at
      // a time. The marks live with this search session, not in the project file.
      if (igButton("Mark playhead", (ImVec2){130.f, 0.f})) tas_mark_playhead(state);
      igSameLine(0.f, 6.f);
      if (igButton("Clear marks", (ImVec2){110.f, 0.f})) {
        state->mark_count = 0;
        state->segment = 0;
      }
      if (state->mark_count > 0) {
        if (igButton("<", (ImVec2){28.f, 0.f})) {
          if (state->segment > 0) --state->segment;
        }
        igSameLine(0.f, 4.f);
        if (igButton(">", (ImVec2){28.f, 0.f})) {
          if (state->segment < state->mark_count) ++state->segment;
        }
        igSameLine(0.f, 8.f);
        char segment[128];
        int seg_start = 0, seg_length = 0;
        tas_segment_bounds(state, &seg_start, &seg_length);
        const int seg_end = seg_length > 0 ? seg_start + seg_length : state->api->get_track_last_tick(track) + 1;
        snprintf(segment, sizeof(segment), "segment %d: ticks %d..%d (%d ticks)", state->segment + 1, seg_start, seg_end,
                 seg_end - seg_start);
        igText("%s", segment);
      }
      igTextDisabled("%d marks; each search improves the selected segment only", state->mark_count);

      igInputInt("Start tick", &state->start_tick, 1, 100, ImGuiInputTextFlags_None);
      igSameLine(0.f, 6.f);
      if (igButton("Playhead", (ImVec2){90.f, 0.f})) state->start_tick = state->api->get_current_tick();

      static const char *engines[3] = {"Beam", "Genetic", "Monte Carlo"};
      igSliderInt("Algorithm", &state->engine, 0, 2, engines[state->engine < 0 ? 0 : (state->engine > 2 ? 2 : state->engine)],
                  ImGuiSliderFlags_None);
      // Typed, not dragged: a window of a few hundred ticks is a normal thing to
      // ask for, and a slider that stops at 200 would silently cap it.
      igInputInt("Window", &state->params.window, 10, 100, ImGuiInputTextFlags_None);
      if (state->params.window < 5) state->params.window = 5;
      if (state->params.window > TAS_SEARCH_MAX_WINDOW) state->params.window = TAS_SEARCH_MAX_WINDOW;
      igSameLine(0.f, 6.f);
      igTextDisabled("ticks per window, up to %d", TAS_SEARCH_MAX_WINDOW);

      igInputInt("Ticks to search", &state->length_ticks, 100, 1000, ImGuiInputTextFlags_None);
      if (state->length_ticks < 0) state->length_ticks = 0;
      igSameLine(0.f, 6.f);
      char plan[96];
      const int window = state->params.window > 0 ? state->params.window : 1;
      const int available = last_tick > state->start_tick ? last_tick - state->start_tick : 0;
      int wanted = state->length_ticks;
      if (wanted <= 0 || wanted > available) wanted = available;
      const int windows = state->single_window ? 1 : (available > 0 ? (wanted + window - 1) / window : 0);
      if (state->single_window)
        snprintf(plan, sizeof(plan), "one window of %d ticks", window);
      else if (state->length_ticks > 0 && state->length_ticks > available)
        snprintf(plan, sizeof(plan), "%d ticks asked, %d recorded: %d windows", state->length_ticks, available, windows);
      else if (available <= 0)
        snprintf(plan, sizeof(plan), "nothing to search on this track from tick %d", state->start_tick);
      else
        snprintf(plan, sizeof(plan), "%d ticks, %d windows of %d", wanted, windows, window);
      igTextDisabled("%s", plan);
      if (state->engine == 0)
        igSliderInt("Beam", &state->params.beam, 8, 4096, "%d worlds", ImGuiSliderFlags_None);
      else if (state->engine == 1)
        igSliderInt("Population", &state->params.beam, 8, TAS_EVO_MAX_POP, "%d timings", ImGuiSliderFlags_None);
      else
        igSliderInt("Trials", &state->params.beam, 8, 8192, "%d trials", ImGuiSliderFlags_None);
      igSliderFloat("Corridor", &state->params.corridor, 8.f, 1024.f, "%.0f units", ImGuiSliderFlags_None);
      igSliderFloat("Path penalty", &state->params.deviation_penalty, 0.f, 8.f, "%.2f", ImGuiSliderFlags_None);
      igCheckbox("Vary direction", &state->params.vary_direction);
      igSameLine(0.f, 8.f);
      igCheckbox("Jump", &state->params.vary_jump);
      igSameLine(0.f, 8.f);
      igCheckbox("Hook", &state->params.vary_hook);
      igSameLine(0.f, 8.f);
      igCheckbox("Fire", &state->params.vary_fire);
      igCheckbox("Single window", &state->single_window);
      igSameLine(0.f, 8.f);
      igCheckbox("Export result", &state->export_result);
      igEndDisabled();

      igSeparator();
      igBeginDisabled(state->busy || track < 0);
      if (igButton("Search this window", (ImVec2){-FLT_MIN, 0.f}) && !state->busy) {
        state->single_window = true;
        tas_begin(state);
      }
      if (igButton("Search to the end", (ImVec2){-FLT_MIN, 0.f}) && !state->busy) {
        state->single_window = false;
        tas_begin(state);
      }
      igEndDisabled();
      if (state->busy && igButton("Stop", (ImVec2){-FLT_MIN, 0.f})) tas_reset_run(state);

      if (tas_run_ready(state) && state->busy)
        igProgressBar(tas_run_progress(state), (ImVec2){-FLT_MIN, 0.f}, NULL);
      if (state->status[0]) igTextWrapped("%s", state->status);
      if (state->line_count > 0) {
        igSeparator();
        for (int i = 0; i < state->line_count; ++i) igTextDisabled("%s", state->lines[i]);
      }
      igSeparator();
      igTextDisabled("A window aims at the progress the recorded run makes in it. Arriving there in fewer\n"
                     "ticks is the only thing the search is rewarded for; nothing it finds can be slower.\n"
                     "Corridor only penalises drifting from the recorded line, it does not forbid it.");
    }
  }
  igEnd();
}

static void tas_cli(int argc, const char **argv) {
  tas_state_t *state = g_state;
  if (!state) return;
  tas_beam_params_t params = state->params;
  if (argc > 1) params.window = atoi(argv[1]);
  if (argc > 2) params.beam = atoi(argv[2]);
  if (argc > 3) params.corridor = (float)atof(argv[3]);
  if (argc > 4) params.targets = atoi(argv[4]);
  else params.targets = 0;

  const int track = state->api->get_selected_track();
  state->source_track = track;
  char error[256];
  tas_beam_run_t *run = tas_beam_begin(state->api, track, state->start_tick, &params, error, sizeof(error));
  if (!run) {
    tas_log(state, error);
    return;
  }
  int status = 0;
  while (status == 0) status = tas_beam_step(run, 0.05);
  if (status < 0) {
    tas_log(state, tas_beam_error(run));
    tas_beam_destroy(run);
    return;
  }
  tas_reset_run(state);
  state->run = run;
  tas_export(state);
  tas_beam_destroy(state->run);
  state->run = NULL;
}

static void tas_register_cli(const tas_api_t *api) {
  // The host's script commands take no user pointer, so the state is reached
  // through the file's own: one editor, one plugin instance.
  api->register_script_command("tas_beam", tas_cli);
}

FT_PLUGIN_ABI_EXPORT()

FT_API void *plugin_init(tas_context_t *context, const tas_api_t *api) {
  tas_state_t *state = (tas_state_t *)calloc(1, sizeof(*state));
  if (!state) return NULL;
  state->api = api;
  state->context = context;
  state->show_window = true;
  state->export_result = true;
  state->single_window = true;
  state->start_tick = 0;
  state->params.window = 40;
  state->params.beam = 512;
  state->params.corridor = 96.f;
  state->params.deviation_penalty = 1.f;
  state->params.vary_direction = true;
  state->params.vary_jump = true;
  state->params.vary_hook = false;
  state->params.vary_fire = false;
  state->params.targets = 1;
  snprintf(state->status, sizeof(state->status), "ready");
  g_state = state;
  tas_register_cli(api);
  api->log(FT_LOG_INFO, "TAS Search", "ready: a window aims at the progress of the recorded run");
  return state;
}

FT_API void plugin_update(void *plugin_data) {
  tas_state_t *state = (tas_state_t *)plugin_data;
  if (!state) return;
  igSetCurrentContext(state->context->imgui_context);
  tas_tick(state);

  if (igBeginMainMenuBar()) {
    if (igBeginMenu("TAS Search", true)) {
      igMenuItem_BoolPtr("Show window", NULL, &state->show_window, true);
      igEndMenu();
    }
    igEndMainMenuBar();
  }

  if (state->context->ui_visible) tas_draw_window(state);
}

FT_API void plugin_shutdown(void *plugin_data) {
  tas_state_t *state = (tas_state_t *)plugin_data;
  if (!state) return;
  tas_reset_run(state);
  if (g_state == state) g_state = NULL;
  state->api->log(FT_LOG_INFO, "TAS Search", "unloaded");
  free(state);
}
