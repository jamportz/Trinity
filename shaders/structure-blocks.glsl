// Is there anything solid in each brick? This lets rays skip over empty ones

uniform sampler3D summary_sampler;

void kernel(in ivec3 X, out vec4 block_out)
{
    float any_ = 0.0;
    for (int n=0; n<8; ++n) any_ = max(any_, texelFetch(summary_sampler, 2*X + ivec3(n & 1, (n >> 1) & 1, n >> 2), 0).a);
    block_out = vec4(any_);
}
