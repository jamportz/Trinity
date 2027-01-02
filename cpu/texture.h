// 3D textures in main memory

#pragma once

#include <cstddef>
#include <cstdint>
#include <immintrin.h>

enum Format { R8, RGBA8, R16F, RG16F, RGBA16F, R32F, RGBA32F, RGBA8UI };

static const int FORMAT_BYTES[] = { 1, 4, 2, 4, 8, 4, 16, 4 };

inline __attribute__((always_inline)) __m128 loadTexel(const uint8_t* p, Format format)
{
    switch (format)
    {
        case RGBA16F: return _mm_cvtph_ps(_mm_loadl_epi64((const __m128i*)p));
        case R32F:    return _mm_blend_ps(_mm_load_ss((const float*)p), _mm_setr_ps(0.0f, 0.0f, 0.0f, 1.0f), 14);
        case RGBA32F: return _mm_loadu_ps((const float*)p);
        case R16F:    return _mm_blend_ps(_mm_cvtph_ps(_mm_cvtsi32_si128(*(const uint16_t*)p)), _mm_setr_ps(0.0f, 0.0f, 0.0f, 1.0f), 14);
        case RG16F:   return _mm_blend_ps(_mm_cvtph_ps(_mm_cvtsi32_si128(*(const int*)p)), _mm_setr_ps(0.0f, 0.0f, 0.0f, 1.0f), 12);
        case RGBA8:   return _mm_mul_ps(_mm_cvtepi32_ps(_mm_cvtepu8_epi32(_mm_cvtsi32_si128(*(const int*)p))), _mm_set1_ps(1.0f/255.0f));
        case R8:      return _mm_setr_ps(*p/255.0f, 0.0f, 0.0f, 1.0f);
        default:      return _mm_setzero_ps();
    }
}

inline __attribute__((always_inline)) void storeTexel(uint8_t* p, Format format, __m128 v)
{
    switch (format)
    {
        case RGBA16F: _mm_storel_epi64((__m128i*)p, _mm_cvtps_ph(v, _MM_FROUND_TO_NEAREST_INT)); break;
        case R32F:    _mm_store_ss((float*)p, v); break;
        case RGBA32F: _mm_storeu_ps((float*)p, v); break;
        case R16F:    *(uint16_t*)p = (uint16_t)_mm_cvtsi128_si32(_mm_cvtps_ph(v, _MM_FROUND_TO_NEAREST_INT)); break;
        case RG16F:   *(int*)p = _mm_cvtsi128_si32(_mm_cvtps_ph(v, _MM_FROUND_TO_NEAREST_INT)); break;
        case RGBA8:
        {
            __m128 c = _mm_min_ps(_mm_max_ps(v, _mm_setzero_ps()), _mm_set1_ps(1.0f));
            __m128i i = _mm_cvtps_epi32(_mm_mul_ps(c, _mm_set1_ps(255.0f)));
            i = _mm_packus_epi16(_mm_packs_epi32(i, i), i);
            *(int*)p = _mm_cvtsi128_si32(i);
            break;
        }
        case R8:
        {
            float x = _mm_cvtss_f32(v);
            x = (x > 0.0f) ? ((x < 1.0f) ? x : 1.0f) : 0.0f;
            *p = (uint8_t)(x*255.0f + 0.5f);
            break;
        }
        default: break;
    }
}

// One level of a mip chain
struct Mip
{
    uint8_t* data;
    int w, h, d;

    inline __attribute__((always_inline)) size_t index(int x, int y, int z) const { return ((size_t)z*h + y)*w + x; }
};

// The pools of sparse grids (see js/bricks.js) are stored one tile after another, so that each is contiguous in memory
static const int TILE_SIZE = 18;
static const int TILE_STRIDE = 6144;  // texels between one and the next (so that each has its own pages of memory)

struct Texture
{
    Mip mips[16];
    int levels;
    Format format;
    int repeat;
    int tiled;
    size_t bytes;    // allocated, including mips

    inline __attribute__((always_inline)) size_t tiledIndex(int x, int y, int z) const
    {
        const Mip& m = mips[0];
        unsigned i = (unsigned)x/TILE_SIZE, j = (unsigned)y/TILE_SIZE, k = (unsigned)z/TILE_SIZE;
        size_t tile = ((size_t)k*(m.h/TILE_SIZE) + j)*(m.w/TILE_SIZE) + i;
        return tile*TILE_STRIDE + ((z - k*TILE_SIZE)*TILE_SIZE + (y - j*TILE_SIZE))*TILE_SIZE + (x - i*TILE_SIZE);
    }

    inline __attribute__((always_inline)) size_t index(int level, int x, int y, int z) const
    {
        return tiled ? tiledIndex(x, y, z) : mips[level].index(x, y, z);
    }

    inline __attribute__((always_inline)) __m128 fetch(int level, int x, int y, int z) const
    {
        return loadTexel(mips[level].data + index(level, x, y, z)*FORMAT_BYTES[format], format);
    }

    // Trilinear interpolation between eight texels of the same tile
    inline __attribute__((always_inline)) __m128 sampleTiled(float u, float v, float w) const
    {
        const Mip& m = mips[0];
        float x = u*m.w - 0.5f, y = v*m.h - 0.5f, z = w*m.d - 0.5f;
        int i = (int)x, j = (int)y, k = (int)z;
        const uint8_t* p = m.data + tiledIndex(i, j, k)*8;
        const size_t dy = 8*TILE_SIZE, dz = 8*TILE_SIZE*TILE_SIZE;
        __m256 a = _mm256_cvtph_ps(_mm_loadu_si128((const __m128i*)p));
        __m256 b = _mm256_cvtph_ps(_mm_loadu_si128((const __m128i*)(p + dy)));
        __m256 c = _mm256_cvtph_ps(_mm_loadu_si128((const __m128i*)(p + dz)));
        __m256 d = _mm256_cvtph_ps(_mm_loadu_si128((const __m128i*)(p + dz + dy)));
        __m256 fy = _mm256_set1_ps(y - j), fz = _mm256_set1_ps(z - k);
        a = _mm256_add_ps(a, _mm256_mul_ps(fy, _mm256_sub_ps(b, a)));
        c = _mm256_add_ps(c, _mm256_mul_ps(fy, _mm256_sub_ps(d, c)));
        a = _mm256_add_ps(a, _mm256_mul_ps(fz, _mm256_sub_ps(c, a)));
        __m128 l = _mm256_castps256_ps128(a), r = _mm256_extractf128_ps(a, 1);
        return _mm_add_ps(l, _mm_mul_ps(_mm_set1_ps(x - i), _mm_sub_ps(r, l)));
    }

    // Trilinear interpolation within one level, given normalized coordinates
    inline __attribute__((always_inline)) __m128 sample(int level, float u, float v, float w) const
    {
        const Mip& m = mips[level];
        __m128 size = _mm_setr_ps((float)m.w, (float)m.h, (float)m.d, 1.0f);
        __m128 x = _mm_sub_ps(_mm_mul_ps(_mm_setr_ps(u, v, w, 0.5f), size), _mm_set1_ps(0.5f));
        __m128 cell, f;
        __m128i lo, hi;
        if (repeat)
        {
            cell = _mm_floor_ps(x);
            f = _mm_sub_ps(x, cell);
            __m128i n = _mm_setr_epi32(m.w, m.h, m.d, 1);
            __m128i mask = _mm_sub_epi32(n, _mm_set1_epi32(1)); // (sizes are powers of two)
            __m128i i = _mm_cvttps_epi32(cell);
            lo = _mm_and_si128(i, mask);
            hi = _mm_and_si128(_mm_add_epi32(i, _mm_set1_epi32(1)), mask);
        }
        else
        {
            __m128 last = _mm_sub_ps(size, _mm_set1_ps(1.0f));
            x = _mm_min_ps(_mm_max_ps(x, _mm_setzero_ps()), last); // (this also gets rid of NaNs)
            lo = _mm_cvttps_epi32(x);
            f = _mm_sub_ps(x, _mm_cvtepi32_ps(lo));
            hi = _mm_min_epi32(_mm_add_epi32(lo, _mm_set1_epi32(1)), _mm_cvttps_epi32(last));
        }
        int x0 = _mm_extract_epi32(lo, 0), y0 = _mm_extract_epi32(lo, 1), z0 = _mm_extract_epi32(lo, 2);
        int x1 = _mm_extract_epi32(hi, 0), y1 = _mm_extract_epi32(hi, 1), z1 = _mm_extract_epi32(hi, 2);
        __m128 fx = _mm_shuffle_ps(f, f, 0x00), fy = _mm_shuffle_ps(f, f, 0x55), fz = _mm_shuffle_ps(f, f, 0xaa);

        int B = FORMAT_BYTES[format];
        const uint8_t* p00 = m.data + m.index(0, y0, z0)*B;
        const uint8_t* p10 = m.data + m.index(0, y1, z0)*B;
        const uint8_t* p01 = m.data + m.index(0, y0, z1)*B;
        const uint8_t* p11 = m.data + m.index(0, y1, z1)*B;

        if (format == RGBA16F && x1 == x0 + 1)
        {
            // Load texels in pairs
            size_t o = (size_t)x0*8;
            __m256 a = _mm256_cvtph_ps(_mm_loadu_si128((const __m128i*)(p00 + o)));
            __m256 b = _mm256_cvtph_ps(_mm_loadu_si128((const __m128i*)(p10 + o)));
            __m256 c = _mm256_cvtph_ps(_mm_loadu_si128((const __m128i*)(p01 + o)));
            __m256 d = _mm256_cvtph_ps(_mm_loadu_si128((const __m128i*)(p11 + o)));
            __m256 fy2 = _mm256_set_m128(fy, fy), fz2 = _mm256_set_m128(fz, fz);
            a = _mm256_add_ps(a, _mm256_mul_ps(fy2, _mm256_sub_ps(b, a)));
            c = _mm256_add_ps(c, _mm256_mul_ps(fy2, _mm256_sub_ps(d, c)));
            a = _mm256_add_ps(a, _mm256_mul_ps(fz2, _mm256_sub_ps(c, a)));
            __m128 l = _mm256_castps256_ps128(a), r = _mm256_extractf128_ps(a, 1);
            return _mm_add_ps(l, _mm_mul_ps(fx, _mm_sub_ps(r, l)));
        }

        auto lerp = [](__m128 a, __m128 b, __m128 t) { return _mm_add_ps(a, _mm_mul_ps(t, _mm_sub_ps(b, a))); };
        size_t o0 = (size_t)x0*B, o1 = (size_t)x1*B;
        __m128 a = lerp(lerp(loadTexel(p00 + o0, format), loadTexel(p00 + o1, format), fx), lerp(loadTexel(p10 + o0, format), loadTexel(p10 + o1, format), fx), fy);
        __m128 b = lerp(lerp(loadTexel(p01 + o0, format), loadTexel(p01 + o1, format), fx), lerp(loadTexel(p11 + o0, format), loadTexel(p11 + o1, format), fx), fy);
        return lerp(a, b, fz);
    }
};
