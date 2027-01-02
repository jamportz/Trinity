// The streak left by a spark (see render-sparks-vertex.glsl)

flat in vec3  vLight;
flat in vec4  vEnds;
flat in float vRadius;
layout(location = 0) out vec4 light_out;

void main()
{
    vec2 p = gl_FragCoord.xy - vEnds.xy;
    vec2 along = vEnds.zw - vEnds.xy;
    vec2 d = p - along*clamp(dot(p, along)/max(1.0e-4, dot(along, along)), 0.0, 1.0);
    light_out = vec4(vLight*exp(-2.0*dot(d, d)/(vRadius*vRadius)), 0.0);
}
