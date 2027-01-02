
/**
* Maps of cities, either invented or made from OpenStreetMap data, for js/structure.js to build.
*
* A map has one entry for each column of voxels: (height in meters, material, shade, kind of ground).
* @namespace City
*/
var City = {};

// (as in shaders/structure-common.glsl)
City.GLASS = 1;
City.CONCRETE = 2;
City.BRICK = 3;
City.WOOD = 4;
City.TREE = 5;
City.BRIDGE = 6;

// Kinds of ground
City.LAND = 0;
City.ROAD = 1;
City.PARK = 2;
City.WATER = 3;
City.PAVED = 4;
City.RAIL = 5;
City.SAND = 6;

///////////////////////////////////////////////////////////////
// Drawing maps
///////////////////////////////////////////////////////////////

/** An empty map, covering a square of the given width in meters */
City.blank = function(width, voxel, height)
{
    let n = 8*Math.round(width/voxel/8);
    return { size: [n, n], height: 8*Math.ceil(height/voxel/8), voxel: voxel, data: new Float32Array(4*n*n) };
}

/** Call a function for each column whose center is within a polygon, given as a list of rings of [x, z] in meters, relative to the
*   center. (Rings within others are holes) */
City.fill = function(map, rings, visit)
{
    let [nx, nz] = map.size;
    let h = map.voxel;
    let edges = [];
    let low = Infinity, high = -Infinity;
    for (const ring of rings)
        for (let i=0; i<ring.length; ++i)
        {
            let a = ring[i], b = ring[(i + 1) % ring.length];
            if (a[1] == b[1]) continue;
            edges.push(a[1] < b[1] ? [a, b] : [b, a]);
            low = Math.min(low, a[1], b[1]);
            high = Math.max(high, a[1], b[1]);
        }
    let first = Math.max(0, Math.ceil(low/h + 0.5*nz - 0.5)), last = Math.min(nz - 1, Math.floor(high/h + 0.5*nz - 0.5));
    for (let k=first; k<=last; ++k)
    {
        let z = (k + 0.5 - 0.5*nz)*h;
        let crossings = [];
        for (const [a, b] of edges)
            if (z >= a[1] && z < b[1]) crossings.push(a[0] + (z - a[1])*(b[0] - a[0])/(b[1] - a[1]));
        crossings.sort((a, b) => a - b);
        for (let c=0; c+1<crossings.length; c+=2)
        {
            let from = Math.max(0, Math.ceil(crossings[c]/h + 0.5*nx - 0.5)), to = Math.min(nx - 1, Math.floor(crossings[c+1]/h + 0.5*nx - 0.5));
            for (let i=from; i<=to; ++i) visit(4*(k*nx + i), i, k);
        }
    }
}

/** Add a building, or make part of one taller */
City.build = function(map, rings, height, material, shade)
{
    let top = map.height*map.voxel;
    City.fill(map, rings, n => {
        if (height <= map.data[n]) return;
        map.data[n] = Math.min(height, top);
        map.data[n + 1] = material;
        map.data[n + 2] = shade;
    });
}

/** Set the kind of ground */
City.pave = function(map, rings, kind) { City.fill(map, rings, n => { map.data[n + 3] = kind; }); }

/** The outline of a path of the given width */
City.ribbon = function(points, width)
{
    let left = [], right = [];
    for (let i=0; i<points.length; ++i)
    {
        let a = points[Math.max(0, i - 1)], b = points[Math.min(points.length - 1, i + 1)];
        let dx = b[0] - a[0], dz = b[1] - a[1];
        let l = Math.hypot(dx, dz) || 1.0;
        left.push([points[i][0] - 0.5*width*dz/l, points[i][1] + 0.5*width*dx/l]);
        right.push([points[i][0] + 0.5*width*dz/l, points[i][1] - 0.5*width*dx/l]);
    }
    return [left.concat(right.reverse())];
}

City.random = function(seed)
{
    // Mulberry32
    let a = (seed*2654435761) >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = Math.imul(a ^ (a >>> 15), a | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0)/4294967296;
    };
}

/** Fill an area with trees, given the fraction of it to cover */
City.plant = function(map, rings, cover, random)
{
    let chosen = new Map();
    City.fill(map, rings, (n, i, k) => {
        let key = Math.floor(i/2)*100003 + Math.floor(k/2);
        if (!chosen.has(key)) chosen.set(key, random() < cover ? 7.0 + 9.0*random() : 0.0);
        let height = chosen.get(key);
        if (height > 0.0 && map.data[n] == 0.0 && map.data[n + 3] != City.ROAD && map.data[n + 3] != City.WATER)
        {
            map.data[n] = height;
            map.data[n + 1] = City.TREE;
            map.data[n + 2] = random();
        }
    });
}

///////////////////////////////////////////////////////////////
// An invented city
///////////////////////////////////////////////////////////////

/** Make up a city, with a grid of streets, towers in the middle, houses further out, parks and a river */
City.invent = function(seed, width, voxel)
{
    let map = City.blank(width, voxel, 232.0);
    let random = City.random(seed);
    let half = 0.5*width;
    let angle = 0.16 + 0.1*random();
    let turn = ([u, v]) => [u*Math.cos(angle) - v*Math.sin(angle), u*Math.sin(angle) + v*Math.cos(angle)];
    let box = (u0, v0, u1, v1) => [[[u0, v0], [u1, v0], [u1, v1], [u0, v1]].map(turn)];

    // The river bends around the center
    let river = [];
    for (let s=-1.5; s<=1.5; s+=0.1) river.push([(0.47 + 0.12*Math.sin(2.1*s + 1.0) - 0.16*s*s)*half*1.25, s*half]);
    let riverWidth = 0.085*width;
    let inRiver = (x, z) => river.some(([a, b]) => Math.hypot(x - a, z - b) < 0.5*riverWidth + 22.0);
    City.pave(map, [[[-half, -half], [half, -half], [half, half], [-half, half]]], City.ROAD); // (the blocks are cut out of this)

    const avenue = 27.0, street = 15.0, blockU = 92.0, blockV = 142.0;
    let reach = 0.75*width;
    for (let u=-reach, column=0; u<reach; u+=blockU + street, ++column)
        for (let v=-reach, row=0; v<reach; v+=blockV + avenue, ++row)
        {
            let center = turn([u + 0.5*blockU, v + 0.5*blockV]);
            if (Math.max(Math.abs(center[0]), Math.abs(center[1])) > half + 90.0) continue;
            let distance = Math.hypot(center[0], center[1])/half;
            let block = box(u, v, u + blockU, v + blockV);
            City.pave(map, block, City.LAND);
            if (inRiver(center[0], center[1]) && inRiver(...turn([u, v]))) continue;

            let chance = random();
            if (chance < 0.05 + 0.05*distance || (column == 9 && row >= 5 && row <= 6))
            {
                City.pave(map, block, City.PARK);
                City.plant(map, block, 0.42, random);
                continue;
            }

            // Split the block into plots, which are smaller further out
            let plots = [[u + 3.0, v + 3.0, u + blockU - 3.0, v + blockV - 3.0]];
            let largest = (distance < 0.3) ? 46.0 : (distance < 0.55) ? 34.0 : 21.0;
            for (let i=0; i<plots.length; )
            {
                let [a, b, c, d] = plots[i];
                let long = Math.max(c - a, d - b);
                if (long < largest*(0.8 + 0.6*random())) { ++i; continue; }
                let t = 0.38 + 0.24*random();
                if (c - a > d - b) plots.splice(i, 1, [a, b, a + t*(c - a), d], [a + t*(c - a), b, c, d]);
                else               plots.splice(i, 1, [a, b, c, b + t*(d - b)], [a, b + t*(d - b), c, d]);
            }
            for (const [a, b, c, d] of plots)
            {
                let [x, z] = turn([0.5*(a + c), 0.5*(b + d)]);
                if (inRiver(x, z)) continue;
                let r = Math.hypot(x, z)/half;
                let shade = random();
                if (random() < 0.05 + 0.12*r) { City.plant(map, box(a, b, c, d), 0.5, random); continue; }
                let gap = (r < 0.5) ? 1.0 : 2.5;
                let size = Math.min(c - a, d - b);
                let footprint = (inset) => box(a + gap + inset, b + gap + inset, c - gap - inset, d - gap - inset);
                let tall = Math.exp(-r*r/0.07);
                let height = 9.0 + 26.0*Math.exp(-r*r/0.16)*(0.5 + random()) + 150.0*tall*Math.pow(random(), 2.2);
                if (r > 0.62) height = 6.5 + 5.0*random();
                if (height > 60.0 && size > 20.0)
                {
                    // Towers stand on a wider base, and get narrower towards the top
                    let material = random() < 0.6 ? City.GLASS : City.CONCRETE;
                    City.build(map, footprint(0.0), 18.0 + 10.0*random(), City.CONCRETE, shade);
                    City.build(map, footprint(0.12*size), 0.72*height, material, shade);
                    City.build(map, footprint(0.24*size), height, material, shade);
                }
                else City.build(map, footprint(0.0), height, (height > 32.0) ? City.CONCRETE : (r < 0.62 || random() < 0.35) ? City.BRICK : City.WOOD, shade);
                if (r > 0.45 && random() < 0.5) City.plant(map, box(a, b, c, d), 0.16, random);
            }
        }

    // Clear the river, then bridge it
    let water = City.ribbon(river, riverWidth);
    City.fill(map, water, n => { map.data[n] = 0.0; map.data[n + 1] = 0; map.data[n + 3] = City.WATER; });
    for (let v=-reach, row=0; v<reach; v+=blockV + avenue, ++row)
    {
        if (row % 3 != 1) continue;
        let road = box(-reach, v - avenue + 6.0, reach, v - 6.0);
        City.fill(map, road, n => {
            if (map.data[n + 3] != City.WATER) return;
            map.data[n] = 2.0*voxel;
            map.data[n + 1] = City.BRIDGE;
            map.data[n + 2] = 0.5;
        });
    }
    return map;
}

///////////////////////////////////////////////////////////////
// An invented mountain
///////////////////////////////////////////////////////////////

/** Smooth noise, between -1 and 1 or so, which is different for each seed */
City.noise = function(seed)
{
    let random = City.random(seed);
    let table = Float32Array.from({length: 65536}, () => 2.0*random() - 1.0);
    return (x, z) => {
        let i = Math.floor(x), k = Math.floor(z);
        let f = x - i, g = z - k;
        f = f*f*(3.0 - 2.0*f);
        g = g*g*(3.0 - 2.0*g);
        let at = (i, k) => table[((i & 255) + 256*(k & 255))];
        return (1.0 - g)*((1.0 - f)*at(i, k) + f*at(i + 1, k)) + g*((1.0 - f)*at(i, k + 1) + f*at(i + 1, k + 1));
    };
}

/** The path which an avalanche would take: how far to the side it is, at a given distance from the center */
City.gully = function(z) { return 70.0*Math.sin(z/520.0 + 0.6); }

/** Make up one side of a valley: a snowy mountain, which rises towards -z, with a gully down the middle, a forest lower down, and a few houses at the bottom */
City.mountain = function(seed, width, voxel)
{
    const FOOT = 620.0; // (where the slope starts)
    let noise = City.noise(seed), random = City.random(seed + 1);
    let smoothstep = (a, b, x) => { let t = Math.min(1.0, Math.max(0.0, (x - a)/(b - a))); return t*t*(3.0 - 2.0*t); };
    let level = (x, z) => {
        // Steeper towards the top, up to a ridge
        let up = Math.max(0.0, FOOT - z);
        let h = 0.24*up + 1.15e-4*up*up;
        h = 1750.0*Math.tanh(h/1750.0);

        // Crags, which run downhill, and the gully between them
        let crags = 0.0, size = 1.0;
        for (let n=0; n<5; ++n)
        {
            let s = Math.pow(2.03, n);
            let ridge = 1.0 - 2.0*Math.abs(noise(x*s/620.0 + 7.1*n, z*s/1150.0 + 3.7*n));
            crags += size*ridge;
            size *= 0.47;
        }
        let gully = Math.exp(-Math.pow((x - City.gully(z))/190.0, 2.0));
        let steep = smoothstep(0.0, 1500.0, up);
        h += (26.0 + 190.0*steep)*(crags*(1.0 - 0.85*gully) + 0.3) - 130.0*gully*smoothstep(0.0, 500.0, up)*smoothstep(2700.0, 1700.0, up);
        return Math.max(0.0, (h + 9.0*noise(x/150.0, z/150.0) + 4.0)*smoothstep(-60.0, 260.0, up) + 5.0*(1.0 + noise(x/210.0 + 5.0, z/210.0)));
    };
    const size = 512, across = 8192.0;
    let terrain = { size: size, width: across, data: new Float32Array(size*size) };
    for (let k=0, n=0; k<size; ++k)
        for (let i=0; i<size; ++i, ++n) terrain.data[n] = level(((i + 0.5)/size - 0.5)*across, ((k + 0.5)/size - 0.5)*across);

    let map = City.blank(width, voxel, 0.0);
    map.terrain = terrain;
    let [nx, nz] = map.size;
    map.ground = new Float32Array(nx*nz);
    for (let k=0, n=0; k<nz; ++k)
        for (let i=0; i<nx; ++i, ++n)
        {
            map.ground[n] = City.groundLevel(terrain, (i + 0.5 - 0.5*nx)*voxel, (k + 0.5 - 0.5*nz)*voxel);
            map.data[4*n + 3] = City.PARK;
        }
    map.height = 1e5;

    // Houses, in a hamlet beside the path
    for (let n=0; n<26; ++n)
    {
        let x = 330.0 + 460.0*random(), z = 700.0 + 330.0*random();
        let a = 0.3 + 0.5*random(), u = 5.5 + 3.0*random(), v = 7.0 + 4.0*random();
        let corner = (p, q) => [x + p*Math.cos(a) - q*Math.sin(a), z + p*Math.sin(a) + q*Math.cos(a)];
        City.build(map, [[corner(-u, -v), corner(u, -v), corner(u, v), corner(-u, v)]], 7.0 + 3.0*random(), City.WOOD, random());
    }

    // The forest does not grow where avalanches usually come down, nor high up
    const SPACING = Math.max(5.0, voxel);
    let edge = 0.5*width;
    for (let z=-edge; z<edge; z+=SPACING)
        for (let x=-edge; x<edge; x+=SPACING)
        {
            let [px, pz] = [x + SPACING*(random() - 0.5), z + SPACING*(random() - 0.5)];
            let chance = random(), tall = random();
            let ground = City.groundLevel(terrain, px, pz);
            let aside = Math.abs(px - City.gully(pz)) - 115.0 - 60.0*noise(px/170.0, pz/170.0 + 9.0) - 0.05*Math.max(0.0, pz + 200.0);
            let dense = smoothstep(0.0, 60.0, aside)*smoothstep(640.0, 430.0, ground + 90.0*noise(px/260.0 + 3.0, pz/260.0))*smoothstep(-0.55, 0.05, noise(px/330.0 + 20.0, pz/330.0) + 0.25);
            dense *= (pz > FOOT - 30.0) ? 0.06 : 1.0;
            dense *= smoothstep(edge, 0.8*edge, Math.max(Math.abs(px), Math.abs(pz)) + 0.1*edge*noise(px/120.0, pz/120.0 + 40.0));
            if (chance > 0.62*dense) continue;
            let n = 4*(Math.floor(px/voxel + 0.5*nx) + nx*Math.floor(pz/voxel + 0.5*nz));
            if (!(n >= 0 && n < map.data.length) || map.data[n] > 0.0) continue;
            map.data.set([8.0 + 15.0*tall, City.TREE, random()], n);
        }
    let highest = 0.0;
    for (let n=0; n<nx*nz; ++n) highest = Math.max(highest, map.ground[n] + map.data[4*n]);
    map.height = 8*Math.ceil((highest/voxel + 2.0)/8);
    return map;
}

///////////////////////////////////////////////////////////////
// Real cities, from OpenStreetMap
///////////////////////////////////////////////////////////////

City.servers = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];

City.downloaded = new Map();

City.key = function(place) { return [place.lat.toFixed(4), place.lon.toFixed(4), place.width].join(); }

/** Look up a city or town by name. Returns { name, lat, lon } (or null if there is none) */
City.search = async function(name)
{
    let url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&accept-language=en&featureType=city&q=${encodeURIComponent(name)}`;
    let response = await fetch(url);
    if (!response.ok) throw new Error('Could not look up the name of the city. Try again in a moment');
    let [found] = await response.json();
    return found ? { name: found.display_name.split(',')[0], lat: Number(found.lat), lon: Number(found.lon) } : null;
}

/** Download what there is around the center of a city */
City.download = async function(place)
{
    let key = City.key(place);
    if (City.downloaded.has(key)) return City.downloaded.get(key);
    let dLat = 0.5*place.width/110574.0, dLon = 0.5*place.width/(111320.0*Math.cos(place.lat*Math.PI/180.0));
    let box = [place.lat - dLat, place.lon - dLon, place.lat + dLat, place.lon + dLon].map(x => x.toFixed(5)).join();
    let query = `[out:json][timeout:90][bbox:${box}];(way["building"];relation["building"]["type"="multipolygon"];way["building:part"];`
              + `way["highway"~"^(motorway|trunk|primary|secondary|tertiary|residential|unclassified|living_street|pedestrian)(_link)?$"];`
              + `way["natural"~"^(water|wood)$"];relation["natural"="water"];way["leisure"~"^(park|garden)$"];relation["leisure"="park"];`
              + `way["landuse"~"^(grass|forest|recreation_ground|cemetery)$"];);out geom;`;

    // (Keep a copy, to be kind to the servers)
    let cache = window.caches ? await caches.open('trinity-cities').catch(() => null) : null;
    let name = `https://trinity.invalid/${key}`;
    let response = cache ? await cache.match(name) : null;
    for (const server of City.servers)
    {
        if (response) break;
        let attempt = await fetch(`${server}?data=${encodeURIComponent(query)}`).catch(() => null);
        if (!attempt || !attempt.ok) continue;
        response = attempt;
        if (cache) cache.put(name, attempt.clone()).catch(() => {});
    }
    if (!response) throw new Error('The OpenStreetMap servers are busy. Try again in a moment');
    let data = await response.json();
    if (!data.elements || !data.elements.some(e => e.tags && e.tags.building)) throw new Error(`OpenStreetMap has no buildings for ${place.name}`);
    City.downloaded.set(key, data.elements);
    return data.elements;
}

City.terrains = new Map();

/** Download the height of the ground around a place, from Terrain Tiles (https://registry.opendata.aws/terrain-tiles) */
City.downloadTerrain = async function(place)
{
    let key = City.key(place);
    if (City.terrains.has(key)) return;
    const size = 512, width = 32768.0, zoom = 11;
    let pixels = 256*Math.pow(2, zoom);
    let offsets = Array.from({length: size}, (_, n) => (n + 0.5 - 0.5*size)*width/size);
    let columns = offsets.map(x => (place.lon + x/(111320.0*Math.cos(place.lat*Math.PI/180.0)) + 180.0)/360.0*pixels - 0.5);
    let rows = offsets.map(z => { let a = (place.lat - z/110574.0)*Math.PI/180.0; return 0.5*(1.0 - Math.asinh(Math.tan(a))/Math.PI)*pixels - 0.5; });

    let tiles = new Map();
    let wanted = [];
    for (let y=Math.floor((rows[0] - 2)/256); y<=Math.floor((rows[size-1] + 2)/256); ++y)
        for (let x=Math.floor((columns[0] - 2)/256); x<=Math.floor((columns[size-1] + 2)/256); ++x) wanted.push([x, y]);
    await Promise.all(wanted.map(async ([x, y]) => {
        let response = await fetch(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${zoom}/${x}/${y}.png`);
        if (!response.ok) throw new Error('no terrain');
        let image = await createImageBitmap(await response.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
        let context = Object.assign(document.createElement('canvas'), { width: 256, height: 256 }).getContext('2d', { willReadFrequently: true });
        context.drawImage(image, 0, 0);
        tiles.set([x, y].join(), context.getImageData(0, 0, 256, 256).data);
    }));
    let at = (x, y) => {
        let tile = tiles.get([x >> 8, y >> 8].join());
        let n = 4*((y & 255)*256 + (x & 255));
        return 256.0*tile[n] + tile[n + 1] + tile[n + 2]/256.0 - 32768.0;
    };
    let heights = new Float32Array(size*size);
    rows.forEach((y, k) => columns.forEach((x, i) => {
        // The median of each pixel and its neighbors, as there are some errors
        let values = [];
        for (let m=0; m<9; ++m) values.push(at(Math.round(x) + m % 3 - 1, Math.round(y) + Math.floor(m/3) - 1));
        heights[k*size + i] = values.sort((a, b) => a - b)[4];
    }));

    // What covers the land can only be guessed: water at sea level, plants on steep hills, and buildings elsewhere
    let around = new Uint8Array(4*size*size);
    for (let n=0; n<size*size; ++n)
    {
        let slope = Math.abs(heights[n] - heights[Math.max(0, n - 2)]) + Math.abs(heights[n] - heights[Math.max(0, n - 2*size)]);
        around[4*n + ((heights[n] < 0.6) ? 0 : (slope > 30.0) ? 1 : 2)] = 255;
    }
    let middle = [];
    for (let k=Math.floor(0.42*size); k<0.58*size; ++k) middle.push(...heights.subarray(k*size + Math.floor(0.42*size), k*size + Math.floor(0.58*size)));
    let level = middle.sort((a, b) => a - b)[Math.floor(0.03*middle.length)];
    City.terrains.set(key, { terrain: { size: size, width: width, data: heights.map(h => Math.max(0.0, h - level)) }, around: { size: size, width: width, data: around } });
}

// Height of a building in meters according to its tags, or zero if they don't say
City.taggedHeight = function(tags)
{
    let height = parseFloat(tags.height || tags['building:height']);
    if (height > 0.0) return /ft|'/.test(tags.height || '') ? 0.3048*height : height;
    let levels = parseFloat(tags['building:levels']);
    return (levels > 0.0) ? 3.3*levels + 1.5 : 0.0;
}

/** Make a map from OpenStreetMap elements */
City.fromElements = function(elements, place, voxel)
{
    let scaleX = 111320.0*Math.cos(place.lat*Math.PI/180.0), scaleZ = -110574.0; // (north is towards negative z)
    let project = geometry => geometry.filter(p => p).map(p => [(p.lon - place.lon)*scaleX, (p.lat - place.lat)*scaleZ]);
    let outlines = e => {
        if (e.geometry) return [project(e.geometry)];

        // The outline of a relation can be split into several ways, which have to be joined end to end
        let rings = [];
        for (const role of ['outer', 'inner'])
        {
            let pieces = (e.members || []).filter(m => m.type == 'way' && m.geometry && (m.role || 'outer') == role).map(m => project(m.geometry));
            while (pieces.length)
            {
                let ring = pieces.pop();
                let near = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.01;
                for (let joined=true; joined && !near(ring[0], ring[ring.length-1]); )
                {
                    joined = false;
                    for (let i=0; i<pieces.length; ++i)
                    {
                        let end = ring[ring.length-1];
                        if (near(pieces[i][pieces[i].length-1], end)) pieces[i].reverse();
                        if (!near(pieces[i][0], end)) continue;
                        ring.push(...pieces.splice(i, 1)[0].slice(1));
                        joined = true;
                        break;
                    }
                }
                rings.push(ring);
            }
        }
        return rings;
    };
    let area = ring => 0.5*Math.abs(ring.reduce((sum, a, i) => { let b = ring[(i + 1) % ring.length]; return sum + a[0]*b[1] - b[0]*a[1]; }, 0.0));

    let tagged = elements.filter(e => e.tags);
    let buildings = tagged.filter(e => e.tags.building && e.tags.building != 'no').map(e => ({ id: e.id, tags: e.tags, rings: outlines(e), height: City.taggedHeight(e.tags) })).filter(b => b.rings.length);
    let parts = tagged.filter(e => e.tags['building:part'] && e.tags['building:part'] != 'no').map(e => ({ id: e.id, tags: e.tags, rings: outlines(e), height: City.taggedHeight(e.tags) }));
    let highest = Math.min(900.0, [...buildings, ...parts].reduce((h, b) => Math.max(h, b.height), 30.0));
    let map = City.blank(place.width, voxel, 0.0);
    let [nx, nz] = map.size;

    // The shape of the ground, if it is known
    Object.assign(map, City.terrains.get(City.key(place)));
    map.ground = new Float32Array(nx*nz);
    for (let k=0, n=0; k<nz; ++k) for (let i=0; i<nx; ++i, ++n) map.ground[n] = City.groundLevel(map.terrain, (i + 0.5 - 0.5*nx)*voxel, (k + 0.5 - 0.5*nz)*voxel);
    map.height = 8*Math.ceil(((highest + map.ground.reduce((a, b) => Math.max(a, b), 0.0))/voxel + 2.0)/8);

    // Ground
    const widths = { motorway: 28.0, trunk: 24.0, primary: 20.0, secondary: 16.0, tertiary: 13.0 };
    for (const e of tagged)
    {
        let t = e.tags;
        if (t.leisure || t.landuse || t.natural == 'wood') City.pave(map, outlines(e), City.PARK);
    }
    for (const e of tagged) if (e.tags.natural == 'water') City.pave(map, outlines(e), City.WATER);
    for (const e of tagged)
    {
        if (!e.tags.highway || !e.geometry || e.tags.tunnel) continue;
        let road = City.ribbon(project(e.geometry), widths[e.tags.highway.replace('_link', '')] || 10.0);
        let bridge = (e.tags.bridge && e.tags.bridge != 'no');
        City.fill(map, road, n => {
            if (bridge && map.data[n + 3] == City.WATER) { map.data[n] = 2.0*voxel; map.data[n + 1] = City.BRIDGE; map.data[n + 2] = 0.5; }
            else if (map.data[n + 3] != City.WATER) map.data[n + 3] = City.ROAD;
        });
    }

    // Many buildings have no height, so assume that they are like those around them
    const cell = 250.0;
    let known = new Map();
    for (const b of buildings)
    {
        let ring = b.rings[0];
        b.center = ring.reduce((c, p) => [c[0] + p[0]/ring.length, c[1] + p[1]/ring.length], [0.0, 0.0]);
        b.cell = b.center.map(x => Math.floor(x/cell)).join();
        if (b.height <= 0.0) continue;
        if (!known.has(b.cell)) known.set(b.cell, []);
        known.get(b.cell).push(b.height);
    }
    for (const list of known.values()) list.sort((a, b) => a - b);
    const usual = { house: 7.5, detached: 7.5, semidetached_house: 7.5, terrace: 9.0, bungalow: 5.0, garage: 3.0, garages: 3.0, shed: 3.0, apartments: 17.0, residential: 11.0,
                    office: 22.0, commercial: 15.0, retail: 8.0, hotel: 24.0, industrial: 9.0, warehouse: 9.0, church: 17.0, cathedral: 32.0, hospital: 20.0, school: 10.0, university: 15.0 };
    for (const b of buildings)
    {
        let random = City.random(b.id % 1000003);
        b.shade = random();
        if (b.height > 0.0) continue;
        let near = known.get(b.cell) || [];
        b.height = usual[b.tags.building] || ((near.length >= 5) ? near[Math.floor(near.length*(0.25 + 0.5*random()))] : 9.0);
        if (!usual[b.tags.building] && area(b.rings[0]) < 45.0) b.height = Math.min(b.height, 5.0);
        b.height *= 0.9 + 0.2*random();
    }

    // Some are described in more detail by their parts, which replace the outline
    let detailed = new Float32Array(nx*nz);
    for (const p of parts) if (p.height > 0.0) City.fill(map, p.rings, n => { detailed[n/4] = Math.max(detailed[n/4], p.height); });
    for (const b of buildings)
    {
        let covered = 0, total = 0;
        City.fill(map, b.rings, n => { total++; if (detailed[n/4] > 0.0) covered++; });
        let split = (covered > 0.3*total);
        let wood = (b.tags['building:material'] == 'wood');
        City.fill(map, b.rings, n => {
            let height = split ? (detailed[n/4] || Math.min(b.height, 9.0)) : b.height;
            if (height <= map.data[n]) return;
            map.data[n] = Math.min(height, highest);
            map.data[n + 1] = wood ? City.WOOD : (height > 55.0) ? (b.shade < 0.6 ? City.GLASS : City.CONCRETE) : (height > 24.0) ? City.CONCRETE : City.BRICK;
            map.data[n + 2] = b.shade;
        });
    }

    // Trees in the parks
    let random = City.random(7);
    for (let k=0; k<nz; k+=2)
        for (let i=0; i<nx; i+=2)
        {
            if (random() > 0.3) continue;
            let height = 7.0 + 9.0*random(), shade = random();
            for (let m=0; m<4; ++m)
            {
                let n = 4*((k + (m >> 1))*nx + i + (m & 1));
                if (map.data[n + 3] == City.PARK && map.data[n] == 0.0) map.data.set([height, City.TREE, shade], n);
            }
        }
    return map;
}

///////////////////////////////////////////////////////////////
// Real cities which come with the program (see scripts/pack_city.py)
///////////////////////////////////////////////////////////////

City.packed = {
    'new-york': 'New York', 'london': 'London', 'hong-kong': 'Hong Kong', 'paris': 'Paris', 'tokyo': 'Tokyo', 'chicago': 'Chicago',
    'san-francisco': 'San Francisco', 'dubai': 'Dubai', 'shanghai': 'Shanghai', 'sydney': 'Sydney', 'singapore': 'Singapore'
};

/** Other places, for scenes which are not about cities */
City.places = { 'vesuvius': 'Vesuvius' };

City.files = new Map();

/** Read one of the files in cities/, whose format is described in scripts/pack_city.py */
City.read = function(buffer)
{
    let bytes = new Uint8Array(buffer);
    let first = bytes.indexOf(10) + 1, second = bytes.indexOf(10, first) + 1;
    let text = new TextDecoder().decode(bytes.subarray(0, second)).split('\n');
    if (text[0] != 'TRINITYCITY1') throw new Error('This is not a city');
    let city = JSON.parse(text[1]);
    let n = city.size[0]*city.size[1];
    let [m, pixel] = city.surroundings;
    let [t, spacing] = city.terrain;
    let data = VDB.inflate(bytes.subarray(second), 4*n + m*m + 2*t*t);
    let plane = k => data.subarray(k*n, (k + 1)*n);

    // What covers the area around it: (water, plants, anything else)
    let around = new Uint8Array(4*m*m);
    for (let i=0; i<m*m; ++i)
    {
        let kind = data[4*n + i];
        around[4*i + ((kind == City.WATER) ? 0 : (kind == City.PARK) ? 1 : 2)] = 255;
    }

    // The height of the ground
    let heights = new Float32Array(t*t);
    let steps = data.subarray(4*n + m*m);
    for (let j=0, i=0; j<t; ++j)
        for (let k=0, sum=0; k<t; ++k, ++i)
        {
            sum = (sum + steps[i] + 256*steps[t*t + i]) & 65535;
            heights[i] = 0.1*sum;
        }
    return Object.assign(city, { low: plane(0), high: plane(1), kind: plane(2), color: plane(3), around: { size: m, width: m*pixel, data: around },
                                 terrain: { size: t, width: t*spacing, data: heights } });
}

/** Height of the ground at a position relative to the center, in the same way as in shaders/ground.glsl */
City.groundLevel = function(terrain, x, z)
{
    if (!terrain) return 0.0;
    let n = terrain.size;
    let [i, fi, k, fk] = [x, z].flatMap(a => { let c = Math.min(n - 1, Math.max(0, (a/terrain.width + 0.5)*n - 0.5)), f = Math.min(n - 2, Math.floor(c)); return [f, c - f]; });
    let at = (i, k) => terrain.data[k*n + i];
    return (1 - fk)*((1 - fi)*at(i, k) + fi*at(i + 1, k)) + fk*((1 - fi)*at(i, k + 1) + fi*at(i + 1, k + 1));
}

/** Load the data for a city, given its name in City.packed */
City.load = async function(name)
{
    if (City.files.has(name)) return;
    let embedded = document.getElementById('city-' + name); // (in a version of the page which contains everything)
    let buffer;
    if (embedded) buffer = Uint8Array.from(atob(embedded.textContent.trim()), c => c.charCodeAt(0));
    else
    {
        let response = await fetch(`cities/${name}.city`);
        if (!response.ok) throw new Error(`Could not load the map of ${City.title({ city: name })}`);
        buffer = await response.arrayBuffer();
    }
    City.files.set(name, City.read(buffer));
}

/** Make a map from one of these. The center is relative to that of the data, in meters */
City.fromPacked = function(city, width, voxel, bare=false, center=null)
{
    if (center) city = City.recenter(city, center);
    let map = City.blank(width, voxel, 0.0);
    let [nx, nz] = map.size;
    map.terrain = city.terrain;
    map.ground = new Float32Array(nx*nz);
    let highest = 0.0;
    map.colors = new Uint8Array(4*nx*nz);
    let palette = [];
    for (let i=0; i<city.palette.length; i+=6) palette.push([0, 2, 4].map(k => parseInt(city.palette.substr(i + k, 2), 16)));
    let pixel = (n, count, size) => Math.floor((n + 0.5 - 0.5*count)*voxel/city.pixel + 0.5*size);
    for (let k=0, n=0; k<nz; ++k)
        for (let i=0; i<nx; ++i, n+=4)
        {
            let x = pixel(i, nx, city.size[0]), y = pixel(k, nz, city.size[1]);
            if (center) [x, y] = [x + Math.round(center[0]/city.pixel), y + Math.round(center[1]/city.pixel)];
            if (x < 0 || y < 0 || x >= city.size[0] || y >= city.size[1])
            {
                // (all that is known about places further out is whether they are under water)
                let { size, width: across, data } = city.around;
                let [u, w] = [(i + 0.5 - 0.5*nx)*voxel, (k + 0.5 - 0.5*nz)*voxel].map(a => Math.min(size - 1, Math.max(0, Math.floor((a/across + 0.5)*size))));
                let texel = 4*(w*size + u);
                map.data[n + 3] = (data[texel] > 127) ? City.WATER : (data[texel + 1] > 127) ? City.PARK : 0;
                continue;
            }
            let p = y*city.size[0] + x;
            let color = city.color[p];
            let ground = map.ground[n/4] = City.groundLevel(city.terrain, (i + 0.5 - 0.5*nx)*voxel, (k + 0.5 - 0.5*nz)*voxel);
            map.data[n] = bare ? 0.0 : 0.5*(city.low[p] + 256*city.high[p]);
            highest = Math.max(highest, ground + map.data[n]);
            map.data[n + 1] = city.kind[p] >> 3;
            map.data[n + 2] = ((color*167 + city.low[p]*59) & 31)/31.0; // (so that buildings differ)
            map.data[n + 3] = city.kind[p] & 7;
            if (color) map.colors.set([...palette[color - 1], 255], n);
        }
    map.height = 8*Math.ceil((highest/voxel + 2.0)/8);
    map.around = city.around;
    return map;
}

/** The same city, with its surroundings and the shape of the ground moved so that another place is in the middle */
City.recenter = function(city, [cx, cz])
{
    let { terrain, around } = city;
    let heights = new Float32Array(terrain.data.length);
    for (let k=0, n=0; k<terrain.size; ++k)
        for (let i=0; i<terrain.size; ++i, ++n)
            heights[n] = City.groundLevel(terrain, ((i + 0.5)/terrain.size - 0.5)*terrain.width + cx, ((k + 0.5)/terrain.size - 0.5)*terrain.width + cz);
    let m = around.size, [dx, dz] = [cx, cz].map(c => Math.round(c/around.width*m));
    let cover = new Uint8Array(around.data.length);
    for (let k=0, n=0; k<m; ++k)
        for (let i=0; i<m; ++i, n+=4)
        {
            let from = 4*(Math.min(m - 1, Math.max(0, k + dz))*m + Math.min(m - 1, Math.max(0, i + dx)));
            for (let c=0; c<4; ++c) cover[n + c] = around.data[from + c];
        }
    return Object.assign({}, city, { terrain: Object.assign({}, terrain, { data: heights }), around: Object.assign({}, around, { data: cover }) });
}

/** Is this an actual city? */
City.isReal = function(description) { return !!(description.city || description.place); }

/** The name of a city, given its description */
City.title = function(description)
{
    if (description.model) return description.model;
    if (description.city) return City.packed[description.city] || City.places[description.city] || description.city;
    if (description.mountain) return 'an invented mountain';
    return description.place ? description.place.name : 'an invented city';
}

/** Is everything needed to make a map from this description already here? Otherwise City.fetch has to be called first */
City.isReady = function(description)
{
    if (description.model) return true;
    if (description.city) return City.files.has(description.city);
    return !description.place || City.downloaded.has(City.key(Object.assign({ width: description.width }, description.place)));
}

/** Get whatever is needed to make a map from a description */
City.fetch = async function(description)
{
    if (City.isReady(description)) return;
    if (description.city) await City.load(description.city);
    else
    {
        let place = Object.assign({ width: description.width }, description.place);
        await Promise.all([City.download(place), City.downloadTerrain(place).catch(() => {})]); // (without this, the ground is flat)
    }
}

/**
* Make the map of a city from its description, as stored in the settings of a scene:
*
*   { seed, width, voxel }                       an invented city
*   { mountain: seed, width, voxel }             an invented mountain
*   { city, width, voxel }                       one of those which come with the program (see City.packed)
*   { place: { name, lat, lon }, width, voxel }  anywhere else
*   { model: name, size: [x, y, z], voxel }      not a city at all, but whatever shape is defined by structureSDF in the "collide" program
*
* where the width of the area and the size of each voxel are in meters. (With { bare: true }, buildings and trees are left out. With { center: [x, z] }, a city which comes with the
* program is centered on another part of its map, in meters to the east and south of the usual one) The voxels are made larger or smaller according to the quality setting,
* and larger still if the city would not fit within the given number of bytes of memory.
*/
City.fromDescription = function(description, quality, bytes=Infinity)
{
    let voxel = description.voxel/Math.min(1.5, Math.max(0.5, description.model ? Math.sqrt(quality) : quality));
    while (true)
    {
        let map;
        if (description.city) map = City.fromPacked(City.files.get(description.city), description.width, voxel, description.bare, description.center);
        else if (description.place)
        {
            let place = Object.assign({ width: description.width }, description.place);
            map = City.fromElements(City.downloaded.get(City.key(place)), place, voxel);
        }
        else if (description.model)
        {
            // (in whole bricks, and an odd number of them would put the middle of the object in the middle of a brick)
            let N = description.size.map((x, a) => (a == 1) ? 8*Math.ceil(x/voxel/8) : 16*Math.ceil(x/voxel/16));
            map = { size: [N[0], N[2]], height: N[1], voxel: voxel, data: new Float32Array(4*N[0]*N[2]), dense: true };
        }
        else if (description.mountain) map = City.mountain(description.mountain, description.width, voxel);
        else map = City.invent(description.seed, description.width, voxel);
        let structure = new Structure(map);
        if (structure.bytes() <= bytes || voxel > 16.0) return structure;
        voxel *= 1.25;
    }
}
