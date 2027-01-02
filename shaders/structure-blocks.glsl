// What is there in each brick?
//
//      r:  one if there is anything solid, so that rays can skip over empty ones
//      g:  one if something is moving, or about to
//      b:  one if there is a fire
//      a:  one if there are any loose blocks

uniform sampler3D summary_sampler;

void kernel(in ivec3 X, out vec4 block_out)
{
    float most = 0.0;
    float fire = 0.0;
    for (int n=0; n<8; ++n)
    {
        vec4 summary = texelFetch(summary_sampler, 2*X + ivec3(n & 1, (n >> 1) & 1, n >> 2), 0);
        most = max(most, summary.a);
        fire = max(fire, summary.b);
    }
    block_out = vec4(greaterThan(vec4(most, most, fire, most), vec4(0.2, 0.9, 0.0, 0.6)));
}
