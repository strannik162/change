#ifndef TAS_BEAM_H
#define TAS_BEAM_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "plugin_api.h"

// A beam search over one track's run, chasing the progress the recorded run
// makes. It never looks at a "goal" the game does not expose: the target of a
// window is the arc length the recorded run has covered by the end of that
// window, measured along the recorded path. Arriving there in fewer ticks is
// the whole objective, so the result can only ever be shorter.
//
// Every branch is a real world stepped with the game's own physics, through the
// host's graphics-free simulation API, so what the search finds is a run the
// editor can replay like any other.

typedef struct tas_beam_params_t {
  // Ticks of the recorded run one window covers. Smaller windows search better
  // (less depth for the same width) and cost more frontier rebuilds.
  int window;
  // Surviving worlds per depth. The cost of a depth is `beam * actions` steps.
  int beam;
  // A branch further than this from the recorded path is dropped, in world
  // units (DDNet: 32 units per tile).
  float corridor;
  // Score lost per world unit of distance to the recorded path, in the same
  // units as the progress gained, so 0 ignores the path entirely.
  float deviation_penalty;
  // Which input fields the search may change. A field left out keeps whatever
  // the recorded run had, which is also what makes the recorded run itself one
  // of the branches.
  bool vary_direction, vary_jump, vary_hook, vary_fire;
  // How many windows to run: 0 for the rest of the run, 1 for a single window.
  int targets;
} tas_beam_params_t;

typedef struct tas_beam_result_t {
  int start_tick;      // first tick of the found run
  int ticks;           // ticks the found run takes
  int reference_ticks; // ticks the recorded run takes over the same span
  int sims;            // worlds stepped
  int windows;         // windows searched
  int players;         // players in the group's worlds; only this tee is searched
  // A window the search gave up on and filled with the recorded inputs. The run
  // is still playable, but it is not a found shortcut and may be no faster.
  bool degraded;
} tas_beam_result_t;

typedef struct tas_beam_run_t tas_beam_run_t;

// Starts a search from `start_tick` (a tick of the track's own snippets) to the
// end of the track's run, or for `params->targets` windows. NULL on failure,
// with the reason in `error`.
tas_beam_run_t *tas_beam_begin(const tas_api_t *api, int track, int start_tick, const tas_beam_params_t *params,
                               char *error, size_t error_size);

// Advances the search for at most `budget_seconds` of work. Returns 0 while it
// has more to do, 1 when it is finished and -1 on failure.
int tas_beam_step(tas_beam_run_t *run, double budget_seconds);

bool tas_beam_done(const tas_beam_run_t *run);
const char *tas_beam_error(const tas_beam_run_t *run);
float tas_beam_progress(const tas_beam_run_t *run);
bool tas_beam_result(const tas_beam_run_t *run, tas_beam_result_t *out);
// The found run's input records, tightly packed, `record_size` apart.
const void *tas_beam_records(const tas_beam_run_t *run, int *count);
void tas_beam_destroy(tas_beam_run_t *run);

#endif // TAS_BEAM_H
