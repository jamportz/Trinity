// The average of the rays for each direction found by render-intensity, and over time

uniform sampler2D rays_sampler;
uniform sampler2D previous_sampler;
uniform ivec2 uRays;
uniform float uBlend;
layout(location = 0) out vec4 intensity_out;

void main()
{
    ivec2 p = ivec2(gl_FragCoord.xy);
    vec3 L = vec3(0.0);
    for (int j=0; j<uRays.y; ++j)
        for (int i=0; i<uRays.x; ++i)
            L += texelFetch(rays_sampler, p*uRays + ivec2(i, j), 0).rgb;
    L /= float(uRays.x*uRays.y);
    intensity_out = vec4(mix(texelFetch(previous_sampler, p, 0).rgb, L, uBlend), 1.0);
}
