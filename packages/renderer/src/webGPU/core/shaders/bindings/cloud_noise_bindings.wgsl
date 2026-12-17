// Layout: CloudStage's noise kernels ('auto', one pipeline per entry point).

// r: the cloud's base shape (gradient noise carved by cellular noise); gba: cellular noise at
// three rising frequencies, which erode it at large scale
@group(0) @binding(0) var cloud_shape_out: texture_storage_3d<rgba8unorm, write>;
// rgb: cellular noise at three rising frequencies, which erode the edges
@group(0) @binding(1) var cloud_detail_out: texture_storage_3d<rgba8unorm, write>;
// r: where there are clouds, g: what kind
@group(0) @binding(2) var cloud_weather_out: texture_storage_2d<rgba8unorm, write>;
