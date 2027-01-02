// Runs the compiled kernels on all the cores of the CPU, and looks after the memory of the textures. This is controlled by cpu/glu.js.

#include <atomic>
#include <algorithm>
#include <condition_variable>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <functional>
#include <mutex>
#include <thread>
#include <vector>
#include <dlfcn.h>
#include <sys/mman.h>
#include "texture.h"
#include "leaves.h"

///////////////////////////////////////////////////////////////
// Threads
///////////////////////////////////////////////////////////////

namespace {

class Pool
{
public:
    explicit Pool(int count)
    {
        for (int n=1; n<count; ++n) threads.emplace_back([this] { work(); });
    }

    ~Pool()
    {
        { std::lock_guard<std::mutex> lock(mutex); quit = true; }
        wake.notify_all();
        for (auto& t : threads) t.join();
    }

    // Call the function with consecutive ranges [first, last) which cover [0, total), on all threads at once
    void run(long total, long chunk, const std::function<void(long, long)>& f)
    {
        {
            std::lock_guard<std::mutex> lock(mutex);
            function = &f;
            this->total = total;
            this->chunk = std::max(1L, chunk);
            next = 0;
            busy = (int)threads.size();
            generation++;
        }
        wake.notify_all();
        process();
        std::unique_lock<std::mutex> lock(mutex);
        done.wait(lock, [this] { return busy == 0; });
    }

    int size() const { return (int)threads.size() + 1; }

private:
    void process()
    {
        while (true)
        {
            long first = next.fetch_add(chunk);
            if (first >= total) break;
            (*function)(first, std::min(total, first + chunk));
        }
    }

    void work()
    {
        long seen = 0;
        while (true)
        {
            {
                std::unique_lock<std::mutex> lock(mutex);
                wake.wait(lock, [&] { return quit || generation != seen; });
                if (quit) return;
                seen = generation;
            }
            process();
            std::lock_guard<std::mutex> lock(mutex);
            if (--busy == 0) done.notify_one();
        }
    }

    std::vector<std::thread> threads;
    std::mutex mutex;
    std::condition_variable wake, done;
    const std::function<void(long, long)>* function = nullptr;
    std::atomic<long> next{0};
    long total = 0, chunk = 1, generation = 0;
    int busy = 0;
    bool quit = false;
};

Pool* pool = nullptr;

typedef void (*KernelFunction)(const double* uniforms, Texture* const* textures, Texture* const* outputs, long first, long last, const int* tiles);
std::vector<KernelFunction> kernels;

size_t allocated = 0;

}

extern "C" {

void start(int threads)
{
    delete pool;
    pool = new Pool(threads > 0 ? threads : (int)std::thread::hardware_concurrency());
}

// Call this before the program ends
void stop()
{
    delete pool;
    pool = nullptr;
}

int thread_count() { return pool->size(); }

///////////////////////////////////////////////////////////////
// Textures
///////////////////////////////////////////////////////////////

// (The operating system only provides the memory when it is first written to, and it starts off as zero)
Texture* texture_create(int w, int h, int d, int format, int levels, int repeat, int tiled)
{
    Texture* t = new Texture;
    t->format = (Format)format;
    t->levels = levels;
    t->repeat = repeat;
    t->tiled = tiled;
    t->bytes = 0;
    for (int l=0; l<levels; ++l)
    {
        t->mips[l] = { nullptr, std::max(1, w >> l), std::max(1, h >> l), std::max(1, d >> l) };
        t->bytes += (size_t)t->mips[l].w*t->mips[l].h*t->mips[l].d*FORMAT_BYTES[format];
    }
    if (tiled) t->bytes = (size_t)(w/TILE_SIZE)*(h/TILE_SIZE)*(d/TILE_SIZE)*TILE_STRIDE*FORMAT_BYTES[format];
    t->bytes += 64; // (so that vector loads can go beyond the end)
    void* p = mmap(nullptr, t->bytes, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_NORESERVE, -1, 0);
    if (p == MAP_FAILED) { delete t; return nullptr; }
    madvise(p, t->bytes, tiled ? MADV_NOHUGEPAGE : MADV_HUGEPAGE);
    uint8_t* data = (uint8_t*)p;
    for (int l=0; l<levels; ++l)
    {
        t->mips[l].data = data;
        data += (size_t)t->mips[l].w*t->mips[l].h*t->mips[l].d*FORMAT_BYTES[format];
    }
    allocated += t->bytes;
    return t;
}

void texture_destroy(Texture* t)
{
    munmap(t->mips[0].data, t->bytes);
    allocated -= t->bytes;
    delete t;
}

// Set everything to zero, which also returns the memory to the operating system until it is needed again
void texture_clear(Texture* t)
{
    madvise(t->mips[0].data, t->bytes, MADV_DONTNEED);
}

// The same, but only for some of the tiles of a pool (given as by kernel_run_tiles)
void tiles_clear(Texture* t, const int* tiles, int count)
{
    const size_t bytes = TILE_STRIDE*FORMAT_BYTES[t->format];
    std::vector<size_t> starts(count);
    for (int n=0; n<count; ++n)
        starts[n] = t->tiledIndex(tiles[7*n]*TILE_SIZE, tiles[7*n + 1]*TILE_SIZE, tiles[7*n + 2]*TILE_SIZE)*FORMAT_BYTES[t->format];
    std::sort(starts.begin(), starts.end());
    for (int n=0; n<count; )
    {
        int m = n + 1;
        while (m < count && starts[m] == starts[m-1] + bytes) m++;
        madvise(t->mips[0].data + starts[n], (m - n)*bytes, MADV_DONTNEED);
        n = m;
    }
}

// The greatest magnitude of one of the channels
double texture_max(const Texture* t, int channel)
{
    const Mip& m = t->mips[0];
    std::mutex mutex;
    float result = 0.0f;
    pool->run((long)m.h*m.d, 64, [&](long first, long last) {
        float highest = 0.0f;
        for (long row=first; row<last; ++row)
            for (int x=0; x<m.w; ++x)
            {
                float texel[4];
                _mm_storeu_ps(texel, t->fetch(0, x, (int)(row % m.h), (int)(row/m.h)));
                highest = std::max(highest, std::fabs(texel[channel]));
            }
        std::lock_guard<std::mutex> lock(mutex);
        result = std::max(result, highest);
    });
    return result;
}

// Copy RGBA floats into a box of texels
void texture_upload(Texture* t, int x, int y, int z, int w, int h, int d, const float* data)
{
    int bytes = FORMAT_BYTES[t->format];
    for (int k=0; k<d; ++k)
        for (int j=0; j<h; ++j)
            for (int i=0; i<w; ++i, data+=4)
                storeTexel(t->mips[0].data + t->index(0, x + i, y + j, z + k)*bytes, t->format, _mm_loadu_ps(data));
}

// Copy values which are already in the format of the texture into a range of layers
void texture_upload_raw(Texture* t, int layer, const void* data, double bytes)
{
    const Mip& m = t->mips[0];
    memcpy(m.data + m.index(0, 0, layer)*FORMAT_BYTES[t->format], data, (size_t)bytes);
}

void texture_read_layer(const Texture* t, int layer, float* out)
{
    const Mip& m = t->mips[0];
    for (int y=0; y<m.h; ++y)
        for (int x=0; x<m.w; ++x, out+=4)
            _mm_storeu_ps(out, t->fetch(0, x, y, layer));
}

void texture_read_bytes(const Texture* t, void* out)
{
    const Mip& m = t->mips[0];
    memcpy(out, m.data, (size_t)m.w*m.h*m.d*FORMAT_BYTES[t->format]);
}

// Each level is the average over 2^3 voxels of the one before
void texture_generate_mips(Texture* t)
{
    int bytes = FORMAT_BYTES[t->format];
    for (int l=1; l<t->levels; ++l)
    {
        const Mip& a = t->mips[l-1];
        const Mip& b = t->mips[l];
        pool->run((long)b.h*b.d, 64, [&](long first, long last) {
            for (long row=first; row<last; ++row)
            {
                int y = (int)(row % b.h), z = (int)(row/b.h);
                for (int x=0; x<b.w; ++x)
                {
                    __m128 sum = _mm_setzero_ps();
                    for (int n=0; n<8; ++n)
                        sum = _mm_add_ps(sum, loadTexel(a.data + bytes*a.index(std::min(2*x + (n & 1), a.w-1), std::min(2*y + ((n >> 1) & 1), a.h-1), std::min(2*z + (n >> 2), a.d-1)), t->format));
                    storeTexel(b.data + bytes*b.index(x, y, z), t->format, _mm_mul_ps(sum, _mm_set1_ps(0.125f)));
                }
            }
        });
    }
}

// Memory in use by this process, and the total available on this machine
double memory_used()
{
    long pages = 0, resident = 0;
    if (FILE* f = fopen("/proc/self/statm", "r")) { if (fscanf(f, "%ld %ld", &pages, &resident) != 2) resident = 0; fclose(f); }
    return 4096.0*resident;
}

///////////////////////////////////////////////////////////////
// Kernels
///////////////////////////////////////////////////////////////

// Load a compiled kernel, and return its index (or -1 if that fails)
int kernel_load(const char* path)
{
    void* library = dlopen(path, RTLD_NOW | RTLD_LOCAL);
    if (!library) { fprintf(stderr, "%s\n", dlerror()); return -1; }
    KernelFunction f = (KernelFunction)dlsym(library, "run");
    if (!f) { fprintf(stderr, "%s\n", dlerror()); return -1; }
    kernels.push_back(f);
    return (int)kernels.size() - 1;
}

// Evaluate a kernel at all the voxels of the outputs, a row at a time
void kernel_run(int kernel, const double* uniforms, Texture* const* textures, Texture* const* outputs)
{
    const Mip& m = outputs[0]->mips[0];
    long rows = (long)m.h*m.d;
    long chunk = std::min(std::max(1L, rows/(16L*pool->size())), std::max(1L, 65536L/m.w));
    pool->run(rows, chunk, [&](long first, long last) { kernels[kernel](uniforms, textures, outputs, first, last, nullptr); });
}

// Evaluate a kernel at all the voxels of a list of tiles (given by the positions of each in the pool, and in the virtual grid)
void kernel_run_tiles(int kernel, const double* uniforms, Texture* const* textures, Texture* const* outputs, const int* tiles, int count)
{
    pool->run(count, 4, [&](long first, long last) { kernels[kernel](uniforms, textures, outputs, first, last, tiles); });
}

///////////////////////////////////////////////////////////////
// Output
///////////////////////////////////////////////////////////////

struct Leaves
{
    std::vector<std::vector<uint8_t>> parts;
    size_t total;
};

// Pack blocks of 8^3 texels into the leaves of a VDB grid, given their lowest corners. For each this stores its mask (64 bytes), the size of
// its data (see leaves::encode) and its number of active voxels. Returns the data, to be collected with leaves_take.
Leaves* leaves_encode(const Texture* t, int channel, int components, double threshold, const float* air, int half, int compress,
                      const int* corners, const int* rows, int count, uint8_t* masks, int* sizes, int* active, double* total)
{
    const long chunk = 256;
    leaves::Options options = { channel, components, (float)threshold, air, half, compress };
    Leaves* result = new Leaves;
    result->parts.resize(count/chunk + 1);
    pool->run(count, chunk, [&](long first, long last) {
        std::vector<uint8_t>& buffer = result->parts[first/chunk];
        for (long n=first; n<last; ++n)
            active[n] = leaves::encode(t, corners + 3*n, rows[n], options, buffer, masks + 64*n, sizes + n);
    });
    result->total = 0;
    for (const auto& part : result->parts) result->total += part.size();
    *total = (double)result->total;
    return result;
}

void leaves_take(Leaves* l, uint8_t* out)
{
    for (const auto& part : l->parts) { memcpy(out, part.data(), part.size()); out += part.size(); }
    delete l;
}

}
