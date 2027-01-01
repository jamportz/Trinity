// Coefficients of the next coarser level: the average over the (up to four) fine faces which make up each coarse face

uniform sampler3D C_sampler;  // coefficients of the finer level
uniform ivec3 uFineN;         // resolution of the finer level
uniform ivec3 uRatio;         // coarsening ratio (1 or 2) per axis

vec3 fetchC(in ivec3 X) { return texelFetch(C_sampler, min(X, uFineN - 1), 0).xyz; }

void kernel(in ivec3 X, out vec4 C_out)
{
    ivec3 F = X*uRatio;
    ivec3 d = uRatio - 1;
    vec3 c00 = fetchC(F);
    float x = c00.x + fetchC(F + ivec3(0, d.y, 0)).x + fetchC(F + ivec3(0, 0, d.z)).x + fetchC(F + ivec3(0, d.y, d.z)).x;
    float y = c00.y + fetchC(F + ivec3(d.x, 0, 0)).y + fetchC(F + ivec3(0, 0, d.z)).y + fetchC(F + ivec3(d.x, 0, d.z)).y;
    float z = c00.z + fetchC(F + ivec3(d.x, 0, 0)).z + fetchC(F + ivec3(0, d.y, 0)).z + fetchC(F + ivec3(d.x, d.y, 0)).z;
    C_out = vec4(0.25*vec3(x, y, z), 0.0);
}
