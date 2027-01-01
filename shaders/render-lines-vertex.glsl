// The edges of a box
precision highp float;
uniform mat4 uProjection;
uniform mat4 uView;
uniform vec3 uVolMin;
uniform vec3 uVolMax;

void main()
{
    // 12 edges: 4 parallel to each axis
    int edge = gl_VertexID/2;
    int axis = edge/4;
    vec3 c = vec3(0.0);
    c[axis] = float(gl_VertexID & 1);
    c[(axis + 1)%3] = float(edge & 1);
    c[(axis + 2)%3] = float((edge >> 1) & 1);
    gl_Position = uProjection*uView*vec4(mix(uVolMin, uVolMax, c), 1.0);
}
