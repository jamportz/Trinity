#!/usr/bin/env python3
"""
Makes one of the files in cities/, which describe the center of a real city: the height, material and color of its buildings, its
streets, water, parks, trees and bridges.

    pip install overturemaps shapely scipy pandas pillow
    ./scripts/pack_city.py new-york "New York" 40.7275 -73.9925

The data comes from Overture Maps (https://overturemaps.org), most of it originally from OpenStreetMap, whose license (ODbL) applies to
the result, and the height of the ground from Terrain Tiles (https://registry.opendata.aws/terrain-tiles). Downloads are kept in a folder,
so that running this again is quick.

Format of the output:

    "TRINITYCITY1\\n", then a line of JSON, then the following images one after the other, compressed with zlib.
    Each has one byte per pixel, in rows from west to east, starting from the north:

        height, low byte     in units of half a meter, above the ground there
        height, high byte
        kind                 kind of ground, plus 8 times the material of whatever stands on it (numbered as in js/city.js)
        color                of the walls, as an index into the palette
        surroundings         kind of ground over a much larger area, at low resolution (1024 x 1024)
        terrain, low byte    height of the ground above the water, over that larger area (512 x 512), in units of 0.1 m.
        terrain, high byte   Each pixel contains the change from the one before it in the same row
"""

import argparse, hashlib, json, math, pathlib, subprocess, time, zlib
import numpy as np
import pandas as pd
import shapely
import shapely.ops
from PIL import Image
from scipy import ndimage

LAND, ROAD, PARK, WATER, PAVED, RAIL, SAND = range(7)
NOTHING, GLASS, CONCRETE, BRICK, WOOD, TREE, BRIDGE = range(7)

# Typical colors of walls, for buildings which do not have one in the data, by material
COLORS = {
    'default':   {GLASS: ['#7d8c96', '#8fa0a8', '#66757f', '#9aa39f', '#5d6a70', '#a7a79c'],
                  CONCRETE: ['#b9b2a3', '#a8a196', '#c8bfae', '#9b958b', '#beb09a', '#cfc8bb'],
                  BRICK: ['#9a6a52', '#b08a6a', '#8c5a48', '#c2a98a', '#a67c62', '#b89c82'], WOOD: ['#c9c2b2', '#b5ab98', '#d6cfbf', '#9fa6a5']},
    'new-york':  {BRICK: ['#8a5a47', '#9c6a52', '#a98068', '#7a4b3c', '#b79a7e', '#c4ac8f', '#96705c'], CONCRETE: ['#c9bda6', '#b9ab94', '#a79b8a', '#d3c9b6', '#9e8a78', '#b08e78']},
    'london':    {BRICK: ['#b39a76', '#a78c69', '#9c6b54', '#c4ae8c', '#8e5d4a', '#d8d0c0', '#bba888'], CONCRETE: ['#cfc8b9', '#d9d2c3', '#b9b3a6', '#c4b79f', '#a9a59b']},
    'hong-kong': {BRICK: ['#c9c0b2', '#d4cabb', '#b9aca0', '#c7a99a'], CONCRETE: ['#d8cfc2', '#cbbfb3', '#d9c3b5', '#c3c8c4', '#b8aea4', '#e0d9cc', '#c9b09f']},
    'paris':     {BRICK: ['#d9cbae', '#cfc0a2', '#e0d4ba', '#c6b697', '#d4c5a5'], CONCRETE: ['#d8ccb4', '#cbbda2', '#ddd4c2', '#bfb59f']},
    'tokyo':     {BRICK: ['#c8c3ba', '#b6b0a6', '#d6d2ca', '#a99f93', '#b59d88'], CONCRETE: ['#c9c6be', '#b4b0a8', '#d8d5cd', '#a8a29a', '#bda792']},
    'dubai':     {BRICK: ['#dcc9a8', '#d2bc98', '#e4d6bb', '#c8b08a'], CONCRETE: ['#dccdb2', '#cfc0a8', '#e0d6c4', '#c2b69f']},
    'shanghai':  {BRICK: ['#b98a72', '#c9bba6', '#a67560', '#d3c8b6'], CONCRETE: ['#cdbfae', '#d8cdbd', '#bfae9d', '#c9a893', '#d9d4cb']},
}

USUAL_HEIGHTS = {'house': 7.5, 'detached': 7.5, 'semidetached_house': 7.5, 'terrace': 9.0, 'bungalow': 5.0, 'garage': 3.0, 'garages': 3.0, 'shed': 3.0, 'roof': 5.0, 'kiosk': 3.0,
                 'service': 4.0, 'shelter': 3.0, 'greenhouse': 4.0, 'church': 17.0, 'cathedral': 32.0, 'chapel': 9.0, 'warehouse': 9.0, 'industrial': 9.0, 'parking': 12.0,
                 'bridge_structure': 12.0, 'stadium': 25.0, 'train_station': 12.0}

ROAD_WIDTHS = {'motorway': 24.0, 'trunk': 20.0, 'primary': 18.0, 'secondary': 15.0, 'tertiary': 12.0, 'residential': 9.5, 'unclassified': 9.0, 'living_street': 7.0,
               'pedestrian': 8.0, 'service': 5.0}


SURROUNDINGS, SURROUNDINGS_PIXEL = 1024, 32.0
TERRAIN, TERRAIN_PIXEL = 512, 64.0


def download(folder, lat, lon, width, kinds=('building', 'building_part', 'water', 'land_use', 'land', 'segment', 'infrastructure')):
    folder.mkdir(parents=True, exist_ok=True)
    dlat, dlon = (0.5*width + 60)/110574, (0.5*width + 60)/(111320*math.cos(math.radians(lat)))
    box = f'{lon - dlon:.5f},{lat - dlat:.5f},{lon + dlon:.5f},{lat + dlat:.5f}'
    for kind in kinds:
        path = folder/f'{kind}.parquet'
        for attempt in range(8):
            if path.exists() and path.stat().st_size > 0: break
            subprocess.run(['overturemaps', 'download', '--bbox=' + box, '-f', 'geoparquet', '--type=' + kind, '-o', str(path)], capture_output=True)
            time.sleep(3*(attempt + 1))  # (to be kind to the server)
        if not path.exists(): raise SystemExit(f'could not download {kind}')


def download_terrain(folder, lat, lon, zoom=12):
    """Height of the ground above sea level, on the same grid as the surroundings"""
    folder.mkdir(parents=True, exist_ok=True)
    c = (np.arange(SURROUNDINGS) + 0.5 - 0.5*SURROUNDINGS)*SURROUNDINGS_PIXEL
    lons = lon + c/(111320*math.cos(math.radians(lat)))
    lats = np.radians(lat - c/110574)
    size = 256*2**zoom
    px = (lons + 180)/360*size
    py = (1 - np.log(np.tan(lats) + 1/np.cos(lats))/math.pi)/2*size
    def tile(x, y):
        path = folder/f'{zoom}_{x}_{y}.png'
        if not path.exists() or path.stat().st_size == 0:
            subprocess.run(['curl', '-sf', '-o', str(path), f'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{zoom}/{x}/{y}.png'], check=True)
        rgb = np.asarray(Image.open(path).convert('RGB')).astype(float)
        return rgb @ (256, 1, 1/256) - 32768
    x0, x1, y0, y1 = (int(v//256) for v in (px.min(), px.max(), py.min(), py.max()))
    tiles = np.vstack([np.hstack([tile(x, y) for x in range(x0, x1 + 1)]) for y in range(y0, y1 + 1)])
    where = np.meshgrid(py - 256*y0 - 0.5, px - 256*x0 - 0.5, indexing='ij')
    return ndimage.map_coordinates(tiles, where, order=1, mode='nearest')


def clean_terrain(height, cover, includes_buildings, level=None):
    """Remove errors, and buildings (which some sources of heights include), and measure from the level of the water. This takes the heights and
    kinds of ground of the surroundings, and returns the terrain at its own resolution"""
    height = ndimage.median_filter(height, 3)
    usual = ndimage.median_filter(height, 9)
    height = np.where(abs(height - usual) > 90.0, usual, height)
    if includes_buildings:
        # Keep only what is as wide as several city blocks, except in the countryside
        town = ndimage.gaussian_filter((cover == LAND).astype(float), 3)
        ground = ndimage.gaussian_filter(ndimage.grey_opening(height, 9), 2)
        height = height + np.clip(1.6*town - 0.3, 0, 1)*np.minimum(0.0, ground - height)
    water = (cover == WATER)
    middle = (slice(SURROUNDINGS//2 - 110, SURROUNDINGS//2 + 110),)*2
    if level is None: level = np.median(height[middle][water[middle]]) if water[middle].sum() > 50 else np.percentile(height[middle], 2)
    height = height - level
    height = np.where(water & (height < 6.0), 0.0, np.maximum(height, 1.0))
    height = ndimage.gaussian_filter(height, 0.7)
    return height.reshape(TERRAIN, 2, TERRAIN, 2).mean((1, 3))


class Canvas:
    """Images covering a square, and the means to draw polygons on them"""

    def __init__(self, lat, lon, width, pixel):
        self.n = round(width/pixel)
        self.h = pixel
        self.lat, self.lon, self.width = lat, lon, width
        self.sx, self.sz = 111320*math.cos(math.radians(lat)), -110574
        shape = (self.n, self.n)
        self.height = np.zeros(shape, np.float32)
        self.ground = np.zeros(shape, np.uint8)
        self.material = np.zeros(shape, np.uint8)
        self.color = np.zeros(shape, np.uint8)

    def project(self, geometry):
        """To meters east and south of the northwest corner"""
        return shapely.transform(geometry, lambda p: np.stack([(p[:, 0] - self.lon)*self.sx + 0.5*self.width, (p[:, 1] - self.lat)*self.sz + 0.5*self.width], 1))

    def mask(self, geometry):
        """The pixels whose centers are inside a polygon: (slices, mask of that part of the image), or None"""
        if geometry is None or geometry.is_empty: return None
        polygons = [p for p in shapely.get_parts(geometry) if p.geom_type == 'Polygon']
        rings = [np.asarray(r.coords)[:, :2]/self.h for p in polygons for r in [p.exterior, *p.interiors]]
        if not rings: return None
        a = np.concatenate([r[:-1] for r in rings])
        b = np.concatenate([r[1:] for r in rings])
        x0, x1 = max(0, math.floor(a[:, 0].min())), min(self.n, math.ceil(a[:, 0].max()) + 1)
        z0, z1 = max(0, math.floor(a[:, 1].min())), min(self.n, math.ceil(a[:, 1].max()) + 1)
        if x1 <= x0 or z1 <= z0: return None

        # Find where each row of pixels crosses the edges, and count the crossings from left to right
        down = a[:, 1] > b[:, 1]
        a[down], b[down] = b[down], a[down].copy()
        first = np.clip(np.ceil(a[:, 1] - 0.5), z0, z1).astype(int)
        last = np.clip(np.ceil(b[:, 1] - 0.5), z0, z1).astype(int)
        count = last - first
        keep = count > 0
        if not keep.any(): return None
        a, b, first, count = a[keep], b[keep], first[keep], count[keep]
        edge = np.repeat(np.arange(len(a)), count)
        row = np.arange(count.sum()) - np.repeat(np.cumsum(count) - count, count) + first[edge]
        x = a[edge, 0] + (row + 0.5 - a[edge, 1])*(b[edge, 0] - a[edge, 0])/(b[edge, 1] - a[edge, 1])
        column = np.clip(np.ceil(x - 0.5), x0, x1).astype(int)
        crossings = np.zeros((z1 - z0, x1 - x0 + 1), np.int32)
        np.add.at(crossings, (row - z0, column - x0), 1)
        inside = (np.cumsum(crossings, 1)[:, :-1] & 1).astype(bool)
        return ((slice(z0, z1), slice(x0, x1)), inside) if inside.any() else None

    def pave(self, geometry, kind, unless=None):
        m = self.mask(geometry)
        if m is None: return
        inside = m[1] if unless is None else m[1] & ~np.isin(self.ground[m[0]], unless)
        self.ground[m[0]][inside] = kind

    def build(self, geometry, height, material, color, roof=None, roof_height=0.0, offset=None):
        """Add a building. The offset (if any) is that of its base from the ground, at every pixel"""
        m = self.mask(geometry)
        if m is None: return
        where, inside = m
        h = np.full(inside.shape, height, np.float32)
        if roof and roof_height > 1.0:
            # Distance from the edge, as a fraction of the largest
            zz, xx = np.nonzero(inside)
            points = shapely.points((xx + where[1].start + 0.5)*self.h, (zz + where[0].start + 0.5)*self.h)
            d = shapely.distance(points, geometry.boundary)
            d = np.clip(d/max(d.max(), 0.5*self.h), 0, 1)
            shape = np.sqrt(1 - (1 - d)**2) if roof in ('dome', 'round') else (np.sqrt(d)*0.7 + 0.3*d if roof == 'onion' else d)
            h[zz, xx] = height - roof_height*(1 - shape)
        if offset is not None: h = np.maximum(h + offset[where], min(height, 2.5))
        higher = inside & (h > self.height[where])
        self.height[where][higher] = h[higher]
        self.material[where][higher] = material
        self.color[where][higher] = color


def random(key, n=1):
    """Random numbers from 0 to 1 which depend only on a key"""
    digest = hashlib.sha256(str(key).encode()).digest()
    values = np.frombuffer(digest, np.uint32)[:n]/2.0**32
    return values[0] if n == 1 else values


def rgb(text):
    text = text.lstrip('#')
    if len(text) == 3: text = ''.join(c + c for c in text)
    try: return tuple(int(text[i:i + 2], 16) for i in (0, 2, 4)) if len(text) == 6 else None
    except ValueError: return None


def make_palette(colors):
    """Reduce a list of colors to 255, by repeatedly splitting the most varied group in two"""
    groups = [np.unique(np.array(colors, float), axis=0)]
    while len(groups) < 255:
        spread = [np.ptp(g, axis=0).max()*len(g)**0.3 if len(g) > 1 else 0 for g in groups]
        i = int(np.argmax(spread))
        if spread[i] <= 0: break
        g = groups.pop(i)
        axis = np.argmax(np.ptp(g, axis=0))
        g = g[np.argsort(g[:, axis])]
        groups += [g[:len(g)//2], g[len(g)//2:]]
    return np.array([g.mean(0) for g in groups])


def number(x, default=0.0):
    return float(x) if x is not None and x == x else default


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('slug')
    parser.add_argument('name')
    parser.add_argument('lat', type=float)
    parser.add_argument('lon', type=float)
    parser.add_argument('--width', type=float, default=6000.0, help='of the area, in meters')
    parser.add_argument('--pixel', type=float, default=4.0, help='in meters')
    parser.add_argument('--wooden', action='store_true', help='are houses usually made of wood?')
    parser.add_argument('--bare', action='store_true', help='do the heights of the ground in this part of the world leave out buildings?')
    parser.add_argument('--level', type=float, help='height above sea level to measure from (default: that of any water near the middle)')
    parser.add_argument('--downloads', default='downloads', help='where to keep the downloads')
    parser.add_argument('--output', default=str(pathlib.Path(__file__).resolve().parent.parent/'cities'))
    args = parser.parse_args()

    folder = pathlib.Path(args.downloads)/args.slug
    download(folder, args.lat, args.lon, args.width)
    download(folder/'around', args.lat, args.lon, SURROUNDINGS*SURROUNDINGS_PIXEL, ('water', 'land_cover'))
    elevation = download_terrain(folder/'terrain', args.lat, args.lon)
    canvas = Canvas(args.lat, args.lon, args.width, args.pixel)

    def read(kind, canvas=canvas):
        table = pd.read_parquet(folder/f'{kind}.parquet').rename(columns={'class': 'sort'})
        table['geometry'] = [canvas.project(g) for g in shapely.from_wkb(table['geometry'].to_numpy())]
        return table

    ########################################################
    # Surroundings
    ########################################################

    around = Canvas(args.lat, args.lon, SURROUNDINGS*SURROUNDINGS_PIXEL, SURROUNDINGS_PIXEL)
    cover = read('around/land_cover', around)
    if 'cartography' in cover: cover['size'] = [g.area for g in cover.geometry]
    for row in cover.sort_values('size', ascending=False).itertuples():
        kind = {'urban': LAND, 'barren': SAND if row.subtype == 'barren' else LAND}.get(row.subtype, PARK)
        if row.subtype not in ('barren',): around.pave(row.geometry, kind)
    water = read('around/water', around)
    for row in water[~water['sort'].isin(['cape', 'shoal', 'bay', 'strait', 'fairway', 'fishpond', 'swimming_pool']) & ~water['subtype'].isin(['physical'])].itertuples():
        if row.geometry.geom_type.endswith('Polygon'): around.pave(row.geometry, WATER)
    terrain = np.round(10.0*clean_terrain(elevation, around.ground, not args.bare, args.level))

    # The height of the ground at each pixel of the map (interpolated in the same way as when drawing it)
    c = ((np.arange(canvas.n) + 0.5)*canvas.h - 0.5*canvas.width)/TERRAIN_PIXEL + 0.5*TERRAIN - 0.5
    ground = 0.1*ndimage.map_coordinates(terrain, np.meshgrid(c, c, indexing='ij'), order=1, mode='nearest')

    ########################################################
    # Ground
    ########################################################

    uses = read('land_use')
    land = read('land')
    water = read('water')
    green = {'grass', 'garden', 'park', 'cemetery', 'grave_yard', 'pitch', 'recreation_ground', 'golf_course', 'nature_reserve', 'allotments', 'dog_park', 'meadow', 'village_green', 'track', 'flowerbed'}
    for row in uses[uses['sort'].isin(['plaza', 'pedestrian', 'railway', 'playground'])].itertuples():
        canvas.pave(row.geometry, RAIL if row.subtype == 'transportation' else PAVED)
    for row in uses[uses['sort'].isin(green) | uses['subtype'].isin(['park', 'golf'])].itertuples(): canvas.pave(row.geometry, PARK)
    for row in land[land['subtype'].isin(['forest', 'grass', 'shrub'])].itertuples(): canvas.pave(row.geometry, PARK)
    for row in land[land['sort'].isin(['beach', 'sand'])].itertuples(): canvas.pave(row.geometry, SAND)
    named = water['sort'].isin(['cape', 'shoal', 'bay', 'strait', 'fairway', 'fishpond'])
    for row in water[~named & ~water['subtype'].isin(['physical'])].itertuples():
        if row.geometry.geom_type.endswith('Polygon'): canvas.pave(row.geometry, WATER)
    things = read('infrastructure')
    for row in things[things['sort'].isin(['pier', 'boardwalk'])].itertuples(): canvas.pave(row.geometry, PAVED)

    # Streets, and which of their pixels are on bridges
    roads = read('segment')
    decks = np.zeros((canvas.n, canvas.n), bool)
    roads['order'] = [list(ROAD_WIDTHS).index(c) if c in ROAD_WIDTHS else 99 for c in roads['sort']]
    for row in roads.sort_values('order', ascending=False).itertuples():
        rail = (row.subtype == 'rail')
        if rail and row.sort in ('subway', 'funicular'): continue
        if not rail and row.sort not in ROAD_WIDTHS: continue
        width = 5.0 if rail else ROAD_WIDTHS[row.sort]
        if row.width_rules is not None and len(row.width_rules): width = min(40.0, max(4.0, number(row.width_rules[0]['value'], width)))

        # Parts of each can be a tunnel or a bridge
        line = row.geometry
        flags = row.rail_flags if rail else row.road_flags
        cuts = [(f['between'] if f['between'] is not None else (0.0, 1.0), set(f['values'])) for f in (flags if flags is not None else [])]
        ends = sorted({0.0, 1.0, *(float(x) for c, _ in cuts for x in c)})
        for s, e in zip(ends[:-1], ends[1:]):
            here = set().union(*(v for (a, b), v in cuts if a <= 0.5*(s + e) <= b))
            if 'is_tunnel' in here or 'is_covered' in here: continue
            piece = shapely.ops.substring(line, s, e, normalized=True).buffer(0.5*width, cap_style='flat')
            if 'is_bridge' in here:
                m = canvas.mask(piece)
                if m is not None: decks[m[0]] |= m[1]
            else: canvas.pave(piece, RAIL if rail else ROAD, unless=[WATER] if rail else None)

    ########################################################
    # Buildings
    ########################################################

    buildings = read('building')
    parts = read('building_part')
    buildings = buildings[buildings['is_underground'] != True]
    parts = parts[parts['is_underground'] != True]
    style = {**COLORS['default'], **COLORS.get(args.slug, {})}

    def height(row):
        h = number(row.height)
        return h if h > 0 else 3.3*number(row.num_floors) + 1.5 if number(row.num_floors) > 0 else 0.0

    def material(row, h, shade):
        text = str(row.facade_material or '')
        kind = getattr(row, 'sort', None)
        if 'glass' in text or 'metal' in text: return GLASS if h > 14.0 else CONCRETE
        if 'brick' in text or 'clay' in text: return BRICK if h < 90.0 else CONCRETE
        if 'wood' in text or 'timber' in text: return WOOD
        if text not in ('None', 'nan', ''): return CONCRETE if h > 20.0 else BRICK
        if h > 55.0: return GLASS if (shade < 0.5 and kind != 'apartments') else CONCRETE
        if h > 24.0: return CONCRETE
        if args.wooden and (kind in ('house', 'detached', 'semidetached_house', 'garage', 'shed') or (h < 9.0 and row.geometry.area < 220.0)): return WOOD
        return BRICK

    # Guess missing heights from those of the buildings nearby
    known = {}
    cell = lambda g: (int(g.centroid.x//250), int(g.centroid.y//250))
    for row in buildings.itertuples():
        if height(row) > 0: known.setdefault(cell(row.geometry), []).append(height(row))
    for values in known.values(): values.sort()

    items = []
    colors = []
    covered = np.zeros((canvas.n, canvas.n), bool)
    for table, detailed in ((parts, True), (buildings, False)):
        for row in table.itertuples():
            r = random(row.id, 4)
            h = height(row)
            if detailed:
                if h <= 0: continue
                m = canvas.mask(row.geometry)
                if m is not None: covered[m[0]] |= m[1]
            elif h <= 0:
                near = [x for dz in (-1, 0, 1) for dx in (-1, 0, 1) for x in known.get((cell(row.geometry)[0] + dx, cell(row.geometry)[1] + dz), [])] if len(known.get(cell(row.geometry), [])) < 8 else known[cell(row.geometry)]
                near = sorted(near)
                kind = row.sort
                h = USUAL_HEIGHTS.get(kind) or (near[int(len(near)*(0.2 + 0.5*r[1]))] if len(near) >= 5 else 10.0)
                if kind not in USUAL_HEIGHTS and row.geometry.area < 50.0: h = min(h, 5.0)
                h *= 0.9 + 0.2*r[2]
            outline_only = False
            if not detailed and row.has_parts == True:
                # The shape of this one is described by its parts, so its outline only matters where there are none
                m = canvas.mask(row.geometry)
                if m is not None and covered[m[0]][m[1]].mean() > 0.3: h, outline_only = min(h, 7.0), True
            kind = material(row, h, r[0])
            shade = 0.88 + 0.24*r[3]
            own = rgb(row.facade_color) if isinstance(row.facade_color, str) else None
            if own:
                # (many are more vivid in the data than in real life)
                gray = sum(own)/3
                own = tuple(int(min(225, max(28, gray + (c - gray)*min(1.0, 60/max(1, max(own) - min(own)))))) for c in own)
            color = own or tuple(min(255, int(c*shade)) for c in rgb(style[kind][int(r[1]*len(style[kind]))]))
            colors.append(color)
            roof = row.roof_shape if isinstance(row.roof_shape, str) and row.roof_shape in ('pyramidal', 'dome', 'round', 'onion', 'hipped', 'gabled', 'mansard') else None
            roof_height = number(row.roof_height)
            if roof and roof_height <= 0: roof_height = min(0.5*h, {'dome': 0.5, 'round': 0.3, 'onion': 0.9, 'pyramidal': 0.35}.get(roof, 0.2)*math.sqrt(row.geometry.area))
            # On a slope, the roof is as high above the lowest part of the ground as it should be above level ground (within reason)
            m = canvas.mask(row.geometry)
            if m is not None:
                under = ground[m[0]][m[1]]
                items.append((row.geometry, h, kind, color, roof if not outline_only else None, min(roof_height, h), 0.75*under.min() + 0.25*under.mean()))

    palette = make_palette(colors)
    for geometry, h, kind, color, roof, roof_height, base in items:
        index = int(np.argmin(((palette - color)**2).sum(1)))
        canvas.build(geometry, h, kind, index + 1, roof, roof_height, base - ground)

    # Towers of bridges
    for row in things[things['sort'].isin(['bridge_support'])].itertuples():
        g = row.geometry if row.geometry.geom_type.endswith('Polygon') else row.geometry.buffer(3.0)
        canvas.build(g, number(row.height, 12.0), CONCRETE, int(np.argmin(((palette - (150, 145, 135))**2).sum(1))) + 1)

    ########################################################
    # Bridges rise from their ends, and have to clear the water
    ########################################################

    canvas.ground[decks & (canvas.ground != WATER)] = ROAD
    labels, count = ndimage.label(decks, np.ones((3, 3)))
    street = (canvas.ground == ROAD) & ~decks
    deck_height = np.zeros(decks.shape, np.float32)
    for i, where in enumerate(ndimage.find_objects(labels)):
        where = tuple(slice(max(0, s.start - 1), s.stop + 1) for s in where)
        part = labels[where] == i + 1
        over_water = (canvas.ground[where] == WATER) & part
        span = ndimage.distance_transform_edt(ndimage.binary_closing(canvas.ground[where] == WATER, iterations=2)).max()*2*canvas.h if over_water.any() else 0.0
        top = min(42.0, 7.0 + 0.07*max(0.0, span - 40.0))
        reached = part & ndimage.binary_dilation(street[where], np.ones((3, 3)))
        distance = np.where(reached, 0.0, np.inf)
        frontier, steps = reached, 0
        while frontier.any() and steps < 400:
            steps += 1
            frontier = ndimage.binary_dilation(frontier, np.ones((3, 3))) & part & ~np.isfinite(distance)
            distance[frontier] = steps*canvas.h
        h = np.minimum(top, 4.0 + distance/11.0)
        deck_height[where][part] = h[part]
    free = decks & ((canvas.height == 0) | (canvas.height < deck_height))
    canvas.height[free] = deck_height[free]
    canvas.material[free] = BRIDGE
    canvas.color[free] = int(np.argmin(((palette - (140, 138, 132))**2).sum(1))) + 1

    ########################################################
    # Trees
    ########################################################

    trees = [(g.x, g.y) for g in land[land['sort'] == 'tree'].geometry if g.geom_type == 'Point']
    generator = np.random.default_rng(1)
    woods = np.zeros(decks.shape, bool)
    for row in land[land['subtype'].isin(['forest'])].itertuples():
        m = canvas.mask(row.geometry)
        if m is not None: woods[m[0]] |= m[1]
    density = np.where(woods, 0.16, np.where(canvas.ground == PARK, 0.035 if len(trees) > 3000 else 0.07, 0.0))*(canvas.h/4.0)**2
    zz, xx = np.nonzero(generator.random(decks.shape) < density)
    spots = [(int(x/canvas.h), int(z/canvas.h)) for x, z in trees] + list(zip(xx, zz))
    for x, z in spots:
        size = 7.0 + 8.0*generator.random()
        shape = [(0, 0), (1, 0), (0, 1), (1, 1)][:4 if generator.random() < 0.4 else 1]
        for dx, dz in shape:
            i, j = x + dx, z + dz
            if not (0 <= i < canvas.n and 0 <= j < canvas.n) or canvas.height[j, i] > 0 or canvas.ground[j, i] == WATER: continue
            canvas.height[j, i], canvas.material[j, i], canvas.color[j, i] = size, TREE, 0

    ########################################################

    units = np.clip(np.round(2.0*canvas.height), 0, 65535).astype(np.uint16)
    planes = [units & 255, units >> 8, canvas.ground + 8*canvas.material, canvas.color, around.ground]
    steps = np.diff(terrain, axis=1, prepend=0.0).astype(np.int64) & 65535
    planes += [steps & 255, steps >> 8]
    data = zlib.compress(b''.join(p.astype(np.uint8).tobytes() for p in planes), 9)
    header = {'name': args.name, 'lat': args.lat, 'lon': args.lon, 'size': [canvas.n, canvas.n], 'pixel': args.pixel, 'highest': round(float(canvas.height.max()), 1),
              'surroundings': [SURROUNDINGS, SURROUNDINGS_PIXEL], 'terrain': [TERRAIN, TERRAIN_PIXEL],
              'palette': ''.join('%02x%02x%02x' % tuple(int(round(c)) for c in color) for color in palette), 'attribution': 'OpenStreetMap contributors, Overture Maps Foundation'}
    output = pathlib.Path(args.output)
    output.mkdir(exist_ok=True)
    path = output/f'{args.slug}.city'
    path.write_bytes(b'TRINITYCITY1\n' + json.dumps(header).encode() + b'\n' + data)
    print(f'{path.name}: {len(buildings)} buildings, {len(parts)} parts, {len(spots)} trees, highest {canvas.height.max():.0f} m, {path.stat().st_size/1e6:.2f} MB')


if __name__ == '__main__': main()
