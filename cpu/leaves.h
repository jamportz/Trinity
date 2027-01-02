// Packs the voxels of a texture into the leaves of a VDB grid. This does the same as VDB.Grid.add in js/vdb.js, only faster.

#pragma once

#include <cmath>
#include <cstdint>
#include <cstring>
#include <vector>
#include "texture.h"

namespace leaves {

// Compress a block with LZ4. Returns its size, or 0 if it would not get any smaller.
inline int encodeLZ4(const uint8_t* src, int size, uint8_t* dst, int limit)
{
    int16_t table[4096];
    memset(table, 0xff, sizeof(table));
    auto load = [](const uint8_t* p) { uint32_t x; memcpy(&x, p, 4); return x; };
    int d = 0, anchor = 0, s = 0;
    auto writeLength = [&](int n) { while (n >= 255) { dst[d++] = 255; n -= 255; } dst[d++] = (uint8_t)n; };
    while (s < size - 12)
    {
        uint32_t sequence = load(src + s);
        uint32_t h = (sequence*2654435761u) >> 20;
        int m = table[h];
        table[h] = (int16_t)s;
        if (m < 0 || load(src + m) != sequence) { s++; continue; }
        int length = 4;
        while (s + length < size - 5 && src[m + length] == src[s + length]) length++;
        int literals = s - anchor;
        if (d + literals + 16 + length/255 > limit) return 0;
        dst[d++] = (uint8_t)((std::min(literals, 15) << 4) | std::min(length - 4, 15));
        if (literals >= 15) writeLength(literals - 15);
        memcpy(dst + d, src + anchor, literals);
        d += literals;
        dst[d++] = (uint8_t)(s - m);
        dst[d++] = (uint8_t)((s - m) >> 8);
        if (length - 4 >= 15) writeLength(length - 4 - 15);
        s += length;
        anchor = s;
    }
    int literals = size - anchor;
    if (d + literals + 8 + literals/255 > limit) return 0;
    dst[d++] = (uint8_t)(std::min(literals, 15) << 4);
    if (literals >= 15) writeLength(literals - 15);
    memcpy(dst + d, src + anchor, literals);
    return d + literals;
}

// Wrap data in a Blosc container, with shuffling and LZ4. Returns its size, or 0 if it would not get any smaller.
inline int encodeBlosc(const uint8_t* src, int size, int typesize, uint8_t* out)
{
    if (size < 128) return 0;
    uint8_t shuffled[8192];
    int count = size/typesize;
    for (int b=0; b<typesize; ++b)
        for (int i=0; i<count; ++i) shuffled[b*count + i] = src[i*typesize + b];
    bool split = (typesize <= 16 && count >= 128);
    int streams = split ? typesize : 1;
    int each = size/streams;
    int p = 20;
    auto write = [&](int at, int32_t x) { memcpy(out + at, &x, 4); };
    for (int i=0; i<streams; ++i)
    {
        int compressed = encodeLZ4(shuffled + i*each, each, out + p + 4, each);
        if (!compressed)
        {
            memcpy(out + p + 4, shuffled + i*each, each);
            compressed = each;
        }
        write(p, compressed);
        p += 4 + compressed;
    }
    if (p >= size) return 0;
    out[0] = 2; out[1] = 1; out[2] = (uint8_t)(1 | (split ? 0 : 0x10) | (1 << 5)); out[3] = (uint8_t)typesize;
    write(4, size); write(8, size); write(12, p); write(16, 20);
    return p;
}

struct Options
{
    int channel, components;
    float threshold;
    const float* air;  // the temperature of the undisturbed air: at the ground, its slope, and the lowest (or null to leave the values as they are)
    int half, compress;
};

// Pack the block of 8^3 texels with the given lowest corner, appending the data to a buffer. Returns the number of active voxels. The size
// of the data is negative if it is not compressed. (row is the height of the block within the grid, in voxels)
inline int encode(const Texture* t, const int* corner, int row, const Options& o, std::vector<uint8_t>& buffer, uint8_t* mask, int* size)
{
    const Mip& m = t->mips[0];
    float values[512*3];
    int n = 0;
    memset(mask, 0, 64);
    for (int i=0, v=0; i<8; ++i)
        for (int j=0; j<8; ++j)
            for (int k=0; k<8; ++k, ++v)
            {
                int x = corner[0] + i, y = corner[1] + j, z = corner[2] + k;
                if (x >= m.w || y >= m.h || z >= m.d) continue;
                float texel[4];
                _mm_storeu_ps(texel, t->fetch(0, x, y, z));
                bool on = false;
                for (int c=0; c<o.components; ++c) on = on || std::fabs(texel[o.channel + c]) > o.threshold;
                if (!on) continue;
                mask[v >> 3] |= 1 << (v & 7);
                for (int c=0; c<o.components; ++c)
                {
                    float value = texel[o.channel + c];
                    if (o.air) value = std::fmax(o.air[0] + o.air[1]*(row + j), o.air[2])/std::fmax(0.002f, 1.0f - value);
                    values[n++] = value;
                }
            }
    *size = 0;
    if (!n) return 0;

    uint8_t raw[512*3*4 + 32], packed[2*sizeof(raw)];
    int valueBytes = o.half ? 2 : 4;
    if (o.half)
        for (int i=0; i<n; i+=8)
            _mm_storeu_si128((__m128i*)(raw + 2*i), _mm256_cvtps_ph(_mm256_loadu_ps(values + i), _MM_FROUND_TO_NEAREST_INT));
    else memcpy(raw, values, 4*n);
    int bytes = n*valueBytes;
    int compressed = o.compress ? encodeBlosc(raw, bytes, valueBytes*o.components, packed) : 0;
    const uint8_t* data = compressed ? packed : raw;
    buffer.insert(buffer.end(), data, data + (compressed ? compressed : bytes));
    *size = compressed ? compressed : -bytes;
    return n/o.components;
}

}
