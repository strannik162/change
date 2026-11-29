// Search that improves an existing run instead of building one: a window of the
// recorded inputs is re-timed, an evolutionary population or a Monte Carlo tree
// proposes the timings, and the best one that still reaches the window's target
// replaces it. Anything the search cannot improve is left exactly as recorded, so
// the result is never longer than the run it started from.
#ifndef TAS_EVO_H
#define TAS_EVO_H

#include <stdbool.h>
#include <stddef.h>

#include "plugin_api.h"

#define TAS_EVO_MAX_WINDOW 1000
#define TAS_EVO_MAX_POP 8192

typedef enum tas_evo_mode_t {
  // A population of window timings, each generation bred from the best of the one
  // before: good when a few taps have to move by a tick or two.
  TAS_EVO_MODE_GENETIC = 0,
  // A tree over the window's ticks, promising branches explored more, and every
  // trial finished off with the recorded inputs: good at finding the one odd
  // timing a population would breed away.
  TAS_EVO_MODE_MONTE_CARLO = 1,
} tas_evo_mode_t;

typedef struct tas_evo_params_t {
  // Recorded ticks one window covers. Small windows search better and cost more
  // frontier rebuilds.
  int window;
  // Genetic: individuals per generation. Monte Carlo: trials per window.
  int population;
  // A branch further than `corridor * 8` from the recorded path is dropped.
  float corridor;
  // Score lost per world unit away from the recorded path.
  float deviation_penalty;
  // Which input fields the search may change. A field left out keeps whatever the
  // recorded run had.
  bool vary_direction, vary_jump, vary_hook, vary_fire;
  // How many windows to run: 0 for the rest of the run, 1 for a single window.
  int targets;
  // One of tas_evo_mode_t.
  int mode;
} tas_evo_params_t;

typedef struct tas_evo_result_t {
  int ticks;            // ticks in the found run
  int reference_ticks;  // ticks in the recorded part it covers
  int sims;             // worlds stepped
  int start_tick;       // track tick the found run starts at
  int windows;          // windows searched
  int players;          // players in the group's worlds
  bool degraded;        // some window had to be left as recorded
} tas_evo_result_t;

typedef struct tas_evo_run_t tas_evo_run_t;

tas_evo_run_t *tas_evo_begin(const tas_api_t *api, int track, int start_tick, const tas_evo_params_t *params,
                             char *error, size_t error_size);

// Advances the search for at most `budget_seconds` of work. Returns 0 while it
// has more to do, 1 when it is finished and -1 on failure.
int tas_evo_step(tas_evo_run_t *run, double budget_seconds);

bool tas_evo_done(const tas_evo_run_t *run);
const char *tas_evo_error(const tas_evo_run_t *run);
float tas_evo_progress(const tas_evo_run_t *run);
bool tas_evo_result(const tas_evo_run_t *run, tas_evo_result_t *out);
// The found run's input records, tightly packed, `record_size` apart.
const void *tas_evo_records(const tas_evo_run_t *run, int *count);
void tas_evo_destroy(tas_evo_run_t *run);

#endif // TAS_EVO_H
