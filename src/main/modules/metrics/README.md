# Module: metrics

**Status:** placeholder (scaffolded in Stage 1, implemented in a later stage)

## Purpose
Collect and expose host/system metrics (CPU, memory, disk, network) for
the "Monitor" view's charts.

## Planned responsibilities
- System metrics polling (likely `systeminformation`, added in a later
  stage — intentionally NOT a dependency yet)
- Chart data feed for the renderer (likely `uplot`, added later)
- IPC channels under the `metrics:*` namespace

## Stage 1 scope
None. This folder only exists to establish the module layout.
