// Enough of GLSL, in C++, to compile the simulation kernels (shaders/*.glsl, and the programs of each scene) for the CPU.
//
// The kernels are first translated slightly by cpu/glu.js. In particular swizzles become member functions, so that
// a.xyz = b.zyx  turns into  a.ref_xyz() = b.zyx(). Those needed are listed by the macros SWIZZLES_2 etc.

#pragma once

#include <cmath>
#include <cstdint>
#include <cstring>
#include <immintrin.h>
#include "texture.h"

// Programs are free to use these names, which the C library defines as macros
#undef M_E
#undef M_LOG2E
#undef M_LOG10E
#undef M_LN2
#undef M_LN10
#undef M_PI
#undef M_PI_2
#undef M_PI_4
#undef M_1_PI
#undef M_2_PI
#undef M_2_SQRTPI
#undef M_SQRT2
#undef M_SQRT1_2

#define INLINE inline __attribute__((always_inline))

typedef unsigned int uint;

///////////////////////////////////////////////////////////////
// Vectors
///////////////////////////////////////////////////////////////

template<class T> struct V2;
template<class T> struct V3;
template<class T> struct V4;

typedef V2<float> vec2;  typedef V3<float> vec3;  typedef V4<float> vec4;
typedef V2<int>   ivec2; typedef V3<int>   ivec3; typedef V4<int>   ivec4;
typedef V2<uint>  uvec2; typedef V3<uint>  uvec3; typedef V4<uint>  uvec4;
typedef V2<bool>  bvec2; typedef V3<bool>  bvec3; typedef V4<bool>  bvec4;

// References to some of the components of a vector, which can be assigned to
template<class T> struct Ref2
{
    T &a, &b;
    INLINE void operator=(V2<T> v);
    INLINE void operator+=(V2<T> v); INLINE void operator-=(V2<T> v); INLINE void operator*=(V2<T> v); INLINE void operator/=(V2<T> v);
    INLINE void operator*=(T k) { a *= k; b *= k; }
    INLINE void operator/=(T k) { a /= k; b /= k; }
};
template<class T> struct Ref3
{
    T &a, &b, &c;
    INLINE void operator=(V3<T> v);
    INLINE void operator+=(V3<T> v); INLINE void operator-=(V3<T> v); INLINE void operator*=(V3<T> v); INLINE void operator/=(V3<T> v);
    INLINE void operator*=(T k) { a *= k; b *= k; c *= k; }
    INLINE void operator/=(T k) { a /= k; b /= k; c /= k; }
};
template<class T> struct Ref4
{
    T &a, &b, &c, &d;
    INLINE void operator=(V4<T> v);
};

#define SWIZZLE2(a, b)       INLINE V2<T> a##b() const;       INLINE Ref2<T> ref_##a##b();
#define SWIZZLE3(a, b, c)    INLINE V3<T> a##b##c() const;    INLINE Ref3<T> ref_##a##b##c();
#define SWIZZLE4(a, b, c, d) INLINE V4<T> a##b##c##d() const; INLINE Ref4<T> ref_##a##b##c##d();

template<class T> struct V2
{
    T x, y;
    INLINE V2() {}
    INLINE explicit V2(T s) : x(s), y(s) {}
    template<class A, class B> INLINE V2(A a, B b) : x(T(a)), y(T(b)) {}
    template<class S> INLINE explicit V2(V2<S> v) : x(T(v.x)), y(T(v.y)) {}
    template<class S> INLINE explicit V2(V3<S> v);
    template<class S> INLINE explicit V2(V4<S> v);
    INLINE T& operator[](int i) { return (&x)[i]; }
    SWIZZLES_2
};

template<class T> struct V3
{
    T x, y, z;
    INLINE V3() {}
    INLINE explicit V3(T s) : x(s), y(s), z(s) {}
    template<class A, class B, class C> INLINE V3(A a, B b, C c) : x(T(a)), y(T(b)), z(T(c)) {}
    template<class S, class B> INLINE V3(V2<S> a, B b) : x(T(a.x)), y(T(a.y)), z(T(b)) {}
    template<class A, class S> INLINE V3(A a, V2<S> b) : x(T(a)), y(T(b.x)), z(T(b.y)) {}
    template<class S> INLINE explicit V3(V3<S> v) : x(T(v.x)), y(T(v.y)), z(T(v.z)) {}
    template<class S> INLINE explicit V3(V4<S> v);
    INLINE T& operator[](int i) { return (&x)[i]; }
    SWIZZLES_3
};

template<class T> struct V4
{
    T x, y, z, w;
    INLINE V4() {}
    INLINE explicit V4(T s) : x(s), y(s), z(s), w(s) {}
    template<class A, class B, class C, class D> INLINE V4(A a, B b, C c, D d) : x(T(a)), y(T(b)), z(T(c)), w(T(d)) {}
    template<class S, class B> INLINE V4(V3<S> a, B b) : x(T(a.x)), y(T(a.y)), z(T(a.z)), w(T(b)) {}
    template<class A, class S> INLINE V4(A a, V3<S> b) : x(T(a)), y(T(b.x)), z(T(b.y)), w(T(b.z)) {}
    template<class S, class R> INLINE V4(V2<S> a, V2<R> b) : x(T(a.x)), y(T(a.y)), z(T(b.x)), w(T(b.y)) {}
    template<class S, class C, class D> INLINE V4(V2<S> a, C c, D d) : x(T(a.x)), y(T(a.y)), z(T(c)), w(T(d)) {}
    template<class A, class S, class D> INLINE V4(A a, V2<S> b, D d) : x(T(a)), y(T(b.x)), z(T(b.y)), w(T(d)) {}
    template<class A, class B, class S> INLINE V4(A a, B b, V2<S> c) : x(T(a)), y(T(b)), z(T(c.x)), w(T(c.y)) {}
    template<class S> INLINE explicit V4(V4<S> v) : x(T(v.x)), y(T(v.y)), z(T(v.z)), w(T(v.w)) {}
    INLINE T& operator[](int i) { return (&x)[i]; }
    SWIZZLES_4
};

template<class T> template<class S> INLINE V2<T>::V2(V3<S> v) : x(T(v.x)), y(T(v.y)) {}
template<class T> template<class S> INLINE V2<T>::V2(V4<S> v) : x(T(v.x)), y(T(v.y)) {}
template<class T> template<class S> INLINE V3<T>::V3(V4<S> v) : x(T(v.x)), y(T(v.y)), z(T(v.z)) {}

#undef SWIZZLE2
#undef SWIZZLE3
#undef SWIZZLE4
#define SWIZZLE2(p, q)       template<class T> INLINE V2<T> VEC<T>::p##q() const       { return V2<T>(p, q); }       template<class T> INLINE Ref2<T> VEC<T>::ref_##p##q()       { return Ref2<T>{p, q}; }
#define SWIZZLE3(p, q, r)    template<class T> INLINE V3<T> VEC<T>::p##q##r() const    { return V3<T>(p, q, r); }    template<class T> INLINE Ref3<T> VEC<T>::ref_##p##q##r()    { return Ref3<T>{p, q, r}; }
#define SWIZZLE4(p, q, r, s) template<class T> INLINE V4<T> VEC<T>::p##q##r##s() const { return V4<T>(p, q, r, s); } template<class T> INLINE Ref4<T> VEC<T>::ref_##p##q##r##s() { return Ref4<T>{p, q, r, s}; }
#define VEC V2
SWIZZLES_2
#undef VEC
#define VEC V3
SWIZZLES_3
#undef VEC
#define VEC V4
SWIZZLES_4
#undef VEC

template<class T> INLINE void Ref2<T>::operator=(V2<T> v)  { a = v.x; b = v.y; }
template<class T> INLINE void Ref2<T>::operator+=(V2<T> v) { a += v.x; b += v.y; }
template<class T> INLINE void Ref2<T>::operator-=(V2<T> v) { a -= v.x; b -= v.y; }
template<class T> INLINE void Ref2<T>::operator*=(V2<T> v) { a *= v.x; b *= v.y; }
template<class T> INLINE void Ref2<T>::operator/=(V2<T> v) { a /= v.x; b /= v.y; }
template<class T> INLINE void Ref3<T>::operator=(V3<T> v)  { a = v.x; b = v.y; c = v.z; }
template<class T> INLINE void Ref3<T>::operator+=(V3<T> v) { a += v.x; b += v.y; c += v.z; }
template<class T> INLINE void Ref3<T>::operator-=(V3<T> v) { a -= v.x; b -= v.y; c -= v.z; }
template<class T> INLINE void Ref3<T>::operator*=(V3<T> v) { a *= v.x; b *= v.y; c *= v.z; }
template<class T> INLINE void Ref3<T>::operator/=(V3<T> v) { a /= v.x; b /= v.y; c /= v.z; }
template<class T> INLINE void Ref4<T>::operator=(V4<T> v)  { a = v.x; b = v.y; c = v.z; d = v.w; }

///////////////////////////////////////////////////////////////
// Operators and functions which act on each component
///////////////////////////////////////////////////////////////

#define MAP2(V, e) V(e(x), e(y))
#define BINARY_OPERATOR(op, T)                                                                                           \
    INLINE V2<T> operator op(V2<T> a, V2<T> b) { return V2<T>(a.x op b.x, a.y op b.y); }                                  \
    INLINE V3<T> operator op(V3<T> a, V3<T> b) { return V3<T>(a.x op b.x, a.y op b.y, a.z op b.z); }                      \
    INLINE V4<T> operator op(V4<T> a, V4<T> b) { return V4<T>(a.x op b.x, a.y op b.y, a.z op b.z, a.w op b.w); }          \
    INLINE V2<T> operator op(V2<T> a, T b) { return V2<T>(a.x op b, a.y op b); }                                          \
    INLINE V3<T> operator op(V3<T> a, T b) { return V3<T>(a.x op b, a.y op b, a.z op b); }                                \
    INLINE V4<T> operator op(V4<T> a, T b) { return V4<T>(a.x op b, a.y op b, a.z op b, a.w op b); }                      \
    INLINE V2<T> operator op(T a, V2<T> b) { return V2<T>(a op b.x, a op b.y); }                                          \
    INLINE V3<T> operator op(T a, V3<T> b) { return V3<T>(a op b.x, a op b.y, a op b.z); }                                \
    INLINE V4<T> operator op(T a, V4<T> b) { return V4<T>(a op b.x, a op b.y, a op b.z, a op b.w); }                      \
    INLINE V2<T>& operator op##=(V2<T>& a, V2<T> b) { a = a op b; return a; }                                             \
    INLINE V3<T>& operator op##=(V3<T>& a, V3<T> b) { a = a op b; return a; }                                             \
    INLINE V4<T>& operator op##=(V4<T>& a, V4<T> b) { a = a op b; return a; }                                             \
    INLINE V2<T>& operator op##=(V2<T>& a, T b) { a = a op b; return a; }                                                 \
    INLINE V3<T>& operator op##=(V3<T>& a, T b) { a = a op b; return a; }                                                 \
    INLINE V4<T>& operator op##=(V4<T>& a, T b) { a = a op b; return a; }

BINARY_OPERATOR(+, float) BINARY_OPERATOR(-, float) BINARY_OPERATOR(*, float) BINARY_OPERATOR(/, float)
BINARY_OPERATOR(+, int) BINARY_OPERATOR(-, int) BINARY_OPERATOR(*, int) BINARY_OPERATOR(/, int) BINARY_OPERATOR(%, int)
BINARY_OPERATOR(&, int) BINARY_OPERATOR(|, int) BINARY_OPERATOR(^, int) BINARY_OPERATOR(>>, int) BINARY_OPERATOR(<<, int)
BINARY_OPERATOR(+, uint) BINARY_OPERATOR(-, uint) BINARY_OPERATOR(*, uint) BINARY_OPERATOR(/, uint) BINARY_OPERATOR(%, uint)
BINARY_OPERATOR(&, uint) BINARY_OPERATOR(|, uint) BINARY_OPERATOR(^, uint) BINARY_OPERATOR(>>, uint) BINARY_OPERATOR(<<, uint)

template<class T> INLINE V2<T> operator-(V2<T> a) { return V2<T>(-a.x, -a.y); }
template<class T> INLINE V3<T> operator-(V3<T> a) { return V3<T>(-a.x, -a.y, -a.z); }
template<class T> INLINE V4<T> operator-(V4<T> a) { return V4<T>(-a.x, -a.y, -a.z, -a.w); }

template<class T> INLINE bool operator==(V2<T> a, V2<T> b) { return a.x == b.x && a.y == b.y; }
template<class T> INLINE bool operator==(V3<T> a, V3<T> b) { return a.x == b.x && a.y == b.y && a.z == b.z; }
template<class T> INLINE bool operator==(V4<T> a, V4<T> b) { return a.x == b.x && a.y == b.y && a.z == b.z && a.w == b.w; }
template<class V> INLINE bool operator!=(V a, V b) { return !(a == b); }

// (fast versions of the functions which matter most)
INLINE float floor_(float x) { return _mm_cvtss_f32(_mm_floor_ss(_mm_set_ss(x), _mm_set_ss(x))); }
INLINE float ceil_(float x)  { return _mm_cvtss_f32(_mm_ceil_ss(_mm_set_ss(x), _mm_set_ss(x))); }
INLINE float sqrt_(float x)  { return _mm_cvtss_f32(_mm_sqrt_ss(_mm_set_ss(x))); }
INLINE float min_(float a, float b) { return _mm_cvtss_f32(_mm_min_ss(_mm_set_ss(a), _mm_set_ss(b))); }
INLINE float max_(float a, float b) { return _mm_cvtss_f32(_mm_max_ss(_mm_set_ss(a), _mm_set_ss(b))); }

struct sampler3D  { const Texture* t; };
struct usampler3D { const Texture* t; };
struct sampler2D  { const Texture* t; };

#define COMPONENTWISE1(name, expression)                                                       \
    static INLINE float name(float x) { return expression; }                                          \
    static INLINE vec2 name(vec2 v) { return vec2(name(v.x), name(v.y)); }                             \
    static INLINE vec3 name(vec3 v) { return vec3(name(v.x), name(v.y), name(v.z)); }                  \
    static INLINE vec4 name(vec4 v) { return vec4(name(v.x), name(v.y), name(v.z), name(v.w)); }

#define COMPONENTWISE2(name, expression)                                                                   \
    static INLINE float name(float x, float y) { return expression; }                                             \
    static INLINE vec2 name(vec2 a, vec2 b) { return vec2(name(a.x, b.x), name(a.y, b.y)); }                       \
    static INLINE vec3 name(vec3 a, vec3 b) { return vec3(name(a.x, b.x), name(a.y, b.y), name(a.z, b.z)); }       \
    static INLINE vec4 name(vec4 a, vec4 b) { return vec4(name(a.x, b.x), name(a.y, b.y), name(a.z, b.z), name(a.w, b.w)); }

#define WITH_SCALAR2(name)                                       \
    static INLINE vec2 name(vec2 a, float b) { return name(a, vec2(b)); } \
    static INLINE vec3 name(vec3 a, float b) { return name(a, vec3(b)); } \
    static INLINE vec4 name(vec4 a, float b) { return name(a, vec4(b)); }

///////////////////////////////////////////////////////////////
// Matrices (stored as columns)
///////////////////////////////////////////////////////////////

struct mat2
{
    vec2 c[2];
    INLINE mat2() {}
    INLINE explicit mat2(float s) { c[0] = vec2(s, 0.0f); c[1] = vec2(0.0f, s); }
    INLINE mat2(vec2 a, vec2 b) { c[0] = a; c[1] = b; }
    INLINE mat2(float a, float b, float d, float e) { c[0] = vec2(a, b); c[1] = vec2(d, e); }
    INLINE vec2& operator[](int i) { return c[i]; }
};

struct mat3
{
    vec3 c[3];
    INLINE mat3() {}
    INLINE explicit mat3(float s) { c[0] = vec3(s, 0.0f, 0.0f); c[1] = vec3(0.0f, s, 0.0f); c[2] = vec3(0.0f, 0.0f, s); }
    INLINE mat3(vec3 x, vec3 y, vec3 z) { c[0] = x; c[1] = y; c[2] = z; }
    INLINE mat3(float a, float b, float d, float e, float f, float g, float h, float i, float j) { c[0] = vec3(a, b, d); c[1] = vec3(e, f, g); c[2] = vec3(h, i, j); }
    INLINE vec3& operator[](int i) { return c[i]; }
};

struct mat4
{
    vec4 c[4];
    INLINE mat4() {}
    INLINE explicit mat4(float s) { for (int i=0; i<4; ++i) { c[i] = vec4(0.0f); (&c[i].x)[i] = s; } }
    INLINE mat4(vec4 x, vec4 y, vec4 z, vec4 w) { c[0] = x; c[1] = y; c[2] = z; c[3] = w; }
    INLINE vec4& operator[](int i) { return c[i]; }
};

INLINE vec2 operator*(const mat2& m, vec2 v) { return m.c[0]*v.x + m.c[1]*v.y; }
INLINE vec3 operator*(const mat3& m, vec3 v) { return m.c[0]*v.x + m.c[1]*v.y + m.c[2]*v.z; }
INLINE vec4 operator*(const mat4& m, vec4 v) { return m.c[0]*v.x + m.c[1]*v.y + m.c[2]*v.z + m.c[3]*v.w; }
INLINE vec2 operator*(vec2 v, const mat2& m) { return vec2(v.x*m.c[0].x + v.y*m.c[0].y, v.x*m.c[1].x + v.y*m.c[1].y); }
INLINE vec3 operator*(vec3 v, const mat3& m)
{
    return vec3(v.x*m.c[0].x + v.y*m.c[0].y + v.z*m.c[0].z, v.x*m.c[1].x + v.y*m.c[1].y + v.z*m.c[1].z, v.x*m.c[2].x + v.y*m.c[2].y + v.z*m.c[2].z);
}
INLINE mat2 operator*(const mat2& a, const mat2& b) { return mat2(a*b.c[0], a*b.c[1]); }
INLINE mat3 operator*(const mat3& a, const mat3& b) { return mat3(a*b.c[0], a*b.c[1], a*b.c[2]); }
INLINE mat4 operator*(const mat4& a, const mat4& b) { return mat4(a*b.c[0], a*b.c[1], a*b.c[2], a*b.c[3]); }
INLINE mat3 operator*(const mat3& a, float s) { return mat3(a.c[0]*s, a.c[1]*s, a.c[2]*s); }
INLINE mat3 operator*(float s, const mat3& a) { return a*s; }

// (these are members of the class from which each kernel is derived, so they take priority over functions of the C library)
struct Builtins
{


COMPONENTWISE1(floor, floor_(x))
COMPONENTWISE1(ceil, ceil_(x))
COMPONENTWISE1(fract, x - floor_(x))
COMPONENTWISE1(sqrt, sqrt_(x))
COMPONENTWISE1(inversesqrt, 1.0f/sqrt_(x))
COMPONENTWISE1(abs, __builtin_fabsf(x))
COMPONENTWISE1(sign, (x > 0.0f) ? 1.0f : (x < 0.0f) ? -1.0f : 0.0f)
COMPONENTWISE1(exp, __builtin_expf(x))
COMPONENTWISE1(exp2, __builtin_exp2f(x))
COMPONENTWISE1(log, __builtin_logf(x))
COMPONENTWISE1(log2, __builtin_log2f(x))
COMPONENTWISE1(sin, __builtin_sinf(x))
COMPONENTWISE1(cos, __builtin_cosf(x))
COMPONENTWISE1(tan, __builtin_tanf(x))
COMPONENTWISE1(asin, __builtin_asinf(x))
COMPONENTWISE1(acos, __builtin_acosf(x))
COMPONENTWISE1(atan, __builtin_atanf(x))
COMPONENTWISE1(sinh, __builtin_sinhf(x))
COMPONENTWISE1(cosh, __builtin_coshf(x))
COMPONENTWISE1(tanh, __builtin_tanhf(x))
COMPONENTWISE1(radians, x*0.017453292519943295f)
COMPONENTWISE1(degrees, x*57.29577951308232f)
COMPONENTWISE1(round, __builtin_roundf(x))
COMPONENTWISE1(trunc, __builtin_truncf(x))
COMPONENTWISE2(pow, __builtin_powf(x, y))
COMPONENTWISE2(atan, __builtin_atan2f(x, y))
COMPONENTWISE2(min, min_(x, y))
COMPONENTWISE2(max, max_(x, y))
COMPONENTWISE2(mod, x - y*floor_(x/y))
COMPONENTWISE2(step, (y < x) ? 0.0f : 1.0f)
WITH_SCALAR2(min)
WITH_SCALAR2(max)
WITH_SCALAR2(mod)
static INLINE vec2 step(float a, vec2 b) { return step(vec2(a), b); }
static INLINE vec3 step(float a, vec3 b) { return step(vec3(a), b); }
static INLINE vec4 step(float a, vec4 b) { return step(vec4(a), b); }

#define INTEGER_FUNCTIONS(T)                                                                                              \
    static INLINE T min(T a, T b) { return (b < a) ? b : a; }                                                                    \
    static INLINE T max(T a, T b) { return (a < b) ? b : a; }                                                                    \
    static INLINE V2<T> min(V2<T> a, V2<T> b) { return V2<T>(min(a.x, b.x), min(a.y, b.y)); }                                     \
    static INLINE V2<T> max(V2<T> a, V2<T> b) { return V2<T>(max(a.x, b.x), max(a.y, b.y)); }                                     \
    static INLINE V3<T> min(V3<T> a, V3<T> b) { return V3<T>(min(a.x, b.x), min(a.y, b.y), min(a.z, b.z)); }                      \
    static INLINE V3<T> max(V3<T> a, V3<T> b) { return V3<T>(max(a.x, b.x), max(a.y, b.y), max(a.z, b.z)); }                      \
    static INLINE V2<T> min(V2<T> a, T b) { return min(a, V2<T>(b)); }                                                            \
    static INLINE V2<T> max(V2<T> a, T b) { return max(a, V2<T>(b)); }                                                            \
    static INLINE V3<T> min(V3<T> a, T b) { return min(a, V3<T>(b)); }                                                            \
    static INLINE V3<T> max(V3<T> a, T b) { return max(a, V3<T>(b)); }                                                            \
    static INLINE T clamp(T x, T a, T b) { return min(max(x, a), b); }                                                            \
    static INLINE V2<T> clamp(V2<T> x, V2<T> a, V2<T> b) { return min(max(x, a), b); }                                            \
    static INLINE V3<T> clamp(V3<T> x, V3<T> a, V3<T> b) { return min(max(x, a), b); }                                            \
    static INLINE V2<T> clamp(V2<T> x, T a, T b) { return min(max(x, a), b); }                                                    \
    static INLINE V3<T> clamp(V3<T> x, T a, T b) { return min(max(x, a), b); }
INTEGER_FUNCTIONS(int)
INTEGER_FUNCTIONS(uint)
static INLINE int abs(int x) { return (x < 0) ? -x : x; }
static INLINE ivec3 abs(ivec3 v) { return ivec3(abs(v.x), abs(v.y), abs(v.z)); }

static INLINE float clamp(float x, float a, float b) { return min(max(x, a), b); }
static INLINE float mix(float a, float b, float t)   { return a + (b - a)*t; }
static INLINE float smoothstep(float a, float b, float x) { float t = clamp((x - a)/(b - a), 0.0f, 1.0f); return t*t*(3.0f - 2.0f*t); }

#define VECTOR_FUNCTIONS(V, MAP, SUM, ANY, ALL, B)                                                    \
    static INLINE V clamp(V x, V a, V b)          { return min(max(x, a), b); }                               \
    static INLINE V clamp(V x, float a, float b)  { return min(max(x, V(a)), V(b)); }                         \
    static INLINE V mix(V a, V b, V t)            { return a + (b - a)*t; }                                   \
    static INLINE V mix(V a, V b, float t)        { return a + (b - a)*t; }                                   \
    static INLINE V smoothstep(V a, V b, V x)     { V t = clamp((x - a)/(b - a), 0.0f, 1.0f); return t*t*(3.0f - 2.0f*t); } \
    static INLINE V smoothstep(float a, float b, V x) { return smoothstep(V(a), V(b), x); }                   \
    static INLINE float dot(V a, V b)             { V p = a*b; return SUM(p); }                               \
    static INLINE float length(V a)               { return sqrt(dot(a, a)); }                                 \
    static INLINE float distance(V a, V b)        { return length(a - b); }                                   \
    static INLINE V normalize(V a)                { return a*(1.0f/length(a)); }                              \
    static INLINE V reflect(V i, V n)             { return i - 2.0f*dot(n, i)*n; }                            \
    static INLINE bool any(B b)                   { return ANY(b); }                                          \
    static INLINE bool all(B b)                   { return ALL(b); }

#define SUM2(p) (p.x + p.y)
#define SUM3(p) (p.x + p.y + p.z)
#define SUM4(p) (p.x + p.y + p.z + p.w)
#define ANY2(b) (b.x || b.y)
#define ANY3(b) (b.x || b.y || b.z)
#define ANY4(b) (b.x || b.y || b.z || b.w)
#define ALL2(b) (b.x && b.y)
#define ALL3(b) (b.x && b.y && b.z)
#define ALL4(b) (b.x && b.y && b.z && b.w)
VECTOR_FUNCTIONS(vec2, MAP2, SUM2, ANY2, ALL2, bvec2)
VECTOR_FUNCTIONS(vec3, MAP3, SUM3, ANY3, ALL3, bvec3)
VECTOR_FUNCTIONS(vec4, MAP4, SUM4, ANY4, ALL4, bvec4)
static INLINE float length(float x) { return abs(x); }

static INLINE float mix(float a, float b, bool t) { return t ? b : a; }
static INLINE vec2 mix(vec2 a, vec2 b, bvec2 t) { return vec2(t.x ? b.x : a.x, t.y ? b.y : a.y); }
static INLINE vec3 mix(vec3 a, vec3 b, bvec3 t) { return vec3(t.x ? b.x : a.x, t.y ? b.y : a.y, t.z ? b.z : a.z); }
static INLINE vec4 mix(vec4 a, vec4 b, bvec4 t) { return vec4(t.x ? b.x : a.x, t.y ? b.y : a.y, t.z ? b.z : a.z, t.w ? b.w : a.w); }
static INLINE vec3 cross(vec3 a, vec3 b) { return vec3(a.y*b.z - a.z*b.y, a.z*b.x - a.x*b.z, a.x*b.y - a.y*b.x); }
static INLINE mat2 transpose(mat2 m) { return mat2(m[0].x, m[1].x, m[0].y, m[1].y); }
static INLINE mat3 transpose(mat3 m) { return mat3(m[0].x, m[1].x, m[2].x, m[0].y, m[1].y, m[2].y, m[0].z, m[1].z, m[2].z); }

#define COMPARISON(name, op)                                                                                        \
    template<class T> static INLINE bvec2 name(V2<T> a, V2<T> b) { return bvec2(a.x op b.x, a.y op b.y); }                  \
    template<class T> static INLINE bvec3 name(V3<T> a, V3<T> b) { return bvec3(a.x op b.x, a.y op b.y, a.z op b.z); }      \
    template<class T> static INLINE bvec4 name(V4<T> a, V4<T> b) { return bvec4(a.x op b.x, a.y op b.y, a.z op b.z, a.w op b.w); }
COMPARISON(lessThan, <)
COMPARISON(lessThanEqual, <=)
COMPARISON(greaterThan, >)
COMPARISON(greaterThanEqual, >=)
COMPARISON(equal, ==)
COMPARISON(notEqual, !=)
static INLINE bvec3 not_(bvec3 b) { return bvec3(!b.x, !b.y, !b.z); }

static INLINE bool isnan(float x) { return __builtin_isnan(x); }
static INLINE bool isinf(float x) { return __builtin_isinf(x); }
static INLINE bvec3 isnan(vec3 v) { return bvec3(isnan(v.x), isnan(v.y), isnan(v.z)); }

template<class To, class From> static INLINE To bitcast(From x) { To y; memcpy(&y, &x, sizeof(y)); return y; }
static INLINE uint  floatBitsToUint(float x) { return bitcast<uint>(x); }
static INLINE float uintBitsToFloat(uint x)  { return bitcast<float>(x); }
static INLINE uvec3 floatBitsToUint(vec3 x)  { return bitcast<uvec3>(x); }
static INLINE vec3  uintBitsToFloat(uvec3 x) { return bitcast<vec3>(x); }
static INLINE uvec4 floatBitsToUint(vec4 x)  { return bitcast<uvec4>(x); }
static INLINE vec4  uintBitsToFloat(uvec4 x) { return bitcast<vec4>(x); }

///////////////////////////////////////////////////////////////
// Textures
///////////////////////////////////////////////////////////////

static INLINE vec4 toVec4(__m128 v) { vec4 r; _mm_storeu_ps(&r.x, v); return r; }

static INLINE vec4 texelFetch(sampler3D s, ivec3 X, int lod) { return toVec4(s.t->fetch(lod, X.x, X.y, X.z)); }
static INLINE vec4 texelFetch(sampler2D s, ivec2 X, int lod) { return toVec4(s.t->fetch(lod, X.x, X.y, 0)); }
static INLINE uvec4 texelFetch(usampler3D s, ivec3 X, int lod)
{
    const uint8_t* p = s.t->mips[0].data + 4*s.t->mips[0].index(X.x, X.y, X.z);
    return uvec4(p[0], p[1], p[2], p[3]);
}
static INLINE ivec3 textureSize(sampler3D s, int lod)  { const Mip& m = s.t->mips[lod]; return ivec3(m.w, m.h, m.d); }
static INLINE ivec3 textureSize(usampler3D s, int lod) { const Mip& m = s.t->mips[lod]; return ivec3(m.w, m.h, m.d); }
static INLINE ivec2 textureSize(sampler2D s, int lod)  { const Mip& m = s.t->mips[lod]; return ivec2(m.w, m.h); }

static INLINE vec4 textureLod(sampler3D s, vec3 uvw, float lod)
{
    const Texture& t = *s.t;
    if (t.tiled) return toVec4(t.sampleTiled(uvw.x, uvw.y, uvw.z));
    if (lod <= 0.0f || t.levels == 1) return toVec4(t.sample(0, uvw.x, uvw.y, uvw.z));
    lod = min(lod, float(t.levels - 1));
    int level = int(lod);
    float f = lod - float(level);
    __m128 a = t.sample(level, uvw.x, uvw.y, uvw.z);
    if (f <= 0.0f) return toVec4(a);
    __m128 b = t.sample(level + 1, uvw.x, uvw.y, uvw.z);
    return toVec4(_mm_add_ps(a, _mm_mul_ps(_mm_set1_ps(f), _mm_sub_ps(b, a))));
}

};
