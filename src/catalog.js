// Offline catalog knowledge: common BrickLink colors and part-category inference.
// Full color/category lists come from Rebrickable when a key is configured.

// BrickLink's colors, with BrickLink's color ids (used for BrickLink images, prices and XML).
// `common` marks the everyday ones shown first in the color picker.
const COMMON_COLORS = new Set([11, 1, 86, 85, 5, 3, 7, 6, 88, 2, 69, 4, 36, 34, 80, 63, 153, 156, 42, 62, 59, 47, 104, 24, 89, 157, 154, 103, 110, 68, 28, 90, 150, 120, 115, 95, 77, 12, 17, 19, 15, 14, 20, 18, 16, 13, 0]);
export const COLORS = [
  [1, 'White', 'FFFFFF'], [2, 'Tan', 'E4CD9E'], [3, 'Yellow', 'F2CD37'], [4, 'Orange', 'FE8A18'],
  [5, 'Red', 'C91A09'], [6, 'Green', '237841'], [7, 'Blue', '0055BF'], [8, 'Brown', '583927'],
  [9, 'Light Gray', '9BA19D'], [10, 'Dark Gray', '6D6E5C'], [11, 'Black', '05131D'], [12, 'Trans-Clear', 'FCFCFC'],
  [13, 'Trans-Black', '635F52'], [14, 'Trans-Dark Blue', '0020A0'], [15, 'Trans-Light Blue', 'AEEFEC'], [16, 'Trans-Neon Green', 'F8F184'],
  [17, 'Trans-Red', 'C91A09'], [18, 'Trans-Neon Orange', 'FF800D'], [19, 'Trans-Yellow', 'F5CD2F'], [20, 'Trans-Green', '84B68D'],
  [21, 'Chrome Gold', 'BBA53D'], [22, 'Chrome Silver', 'E0E0E0'], [23, 'Pink', 'FC97AC'], [24, 'Purple', '81007B'],
  [25, 'Salmon', 'F2705E'], [26, 'Light Salmon', 'FEBABD'], [27, 'Rust', 'B31004'], [28, 'Nougat', 'D09168'],
  [29, 'Earth Orange', 'FA9C1C'], [31, 'Medium Orange', 'FFA70B'], [32, 'Light Orange', 'F9BA61'], [33, 'Light Yellow', 'FBE696'],
  [34, 'Lime', 'BBE90B'], [35, 'Light Lime', 'D9E4A7'], [36, 'Bright Green', '4B9F4A'], [37, 'Medium Green', '73DCA1'],
  [38, 'Light Green', 'C2DAB8'], [39, 'Dark Turquoise', '008F9B'], [40, 'Light Turquoise', '55A5AF'], [41, 'Aqua', 'B3D7D1'],
  [42, 'Medium Blue', '5A93DB'], [43, 'Violet', '4354A3'], [44, 'Light Violet', 'C9CAE2'], [47, 'Dark Pink', 'C870A0'],
  [48, 'Sand Green', 'A0BCAC'], [49, 'Very Light Gray', 'E6E3DA'], [50, 'Trans-Dark Pink', 'DF6695'], [51, 'Trans-Purple', 'A5A5CB'],
  [52, 'Chrome Blue', '6C96BF'], [54, 'Sand Purple', '845E84'], [55, 'Sand Blue', '6074A1'], [56, 'Light Pink', 'FECCCF'],
  [57, 'Chrome Antique Brass', '645A4C'], [58, 'Sand Red', 'D67572'], [59, 'Dark Red', '720E0F'], [60, 'Milky White', 'FFFFFF'],
  [61, 'Pearl Light Gold', 'DCBC81'], [62, 'Light Blue', 'B4D2E3'], [63, 'Dark Blue', '0A3463'], [64, 'Chrome Green', '3CB371'],
  [65, 'Metallic Gold', 'DBAC34'], [66, 'Pearl Light Gray', '9CA3A8'], [67, 'Metallic Silver', 'A5A9B4'], [68, 'Dark Orange', 'A95500'],
  [69, 'Dark Tan', '958A73'], [70, 'Metallic Green', '899B5F'], [71, 'Magenta', '923978'], [72, 'Maersk Blue', '3592C3'],
  [73, 'Medium Violet', '9391E4'], [74, 'Trans-Medium Blue', 'CFE2F7'], [76, 'Medium Lime', 'C7D23C'], [77, 'Pearl Dark Gray', '575857'],
  [80, 'Dark Green', '184632'], [81, 'Flat Dark Gold', 'B48455'], [82, 'Chrome Pink', 'AA4D8E'], [83, 'Pearl White', 'F2F3F2'],
  [84, 'Copper', 'AE7A59'], [85, 'Dark Bluish Gray', '6C6E68'], [86, 'Light Bluish Gray', 'A0A5A9'], [87, 'Sky Blue', '7DBFDD'],
  [88, 'Reddish Brown', '582A12'], [89, 'Dark Purple', '3F3691'], [90, 'Light Nougat', 'F6D7B3'], [93, 'Light Purple', 'CD6298'],
  [94, 'Medium Dark Pink', 'F785B1'], [95, 'Flat Silver', '898788'], [96, 'Very Light Orange', 'F3CF9B'], [97, 'Blue-Violet', 'A3A9FF'],
  [98, 'Trans-Orange', 'F08F1C'], [99, 'Very Light Bluish Gray', 'E6E3E0'], [103, 'Bright Light Yellow', 'FFF03A'], [104, 'Bright Pink', 'E4ADC8'],
  [105, 'Bright Light Blue', '9FC3E9'], [107, 'Trans-Pink', 'E4ADC8'], [108, 'Trans-Bright Green', 'D9E4A7'], [109, 'Dark Blue-Violet', '2032B0'],
  [110, 'Bright Light Orange', 'F8BB3D'], [114, 'Trans-Light Purple', '96709F'], [115, 'Pearl Gold', 'AA7F2E'], [119, 'Pearl Very Light Gray', 'ABADAC'],
  [120, 'Dark Brown', '352100'], [121, 'Trans-Neon Yellow', 'DAB000'], [150, 'Medium Nougat', 'AA7D55'], [152, 'Light Aqua', 'ADC3C0'],
  [153, 'Dark Azure', '078BC9'], [154, 'Lavender', 'E1D5ED'], [155, 'Olive Green', '9B9A5A'], [156, 'Medium Azure', '36AEBF'],
  [157, 'Medium Lavender', 'AC78BA'], [158, 'Yellowish Green', 'DFEEA5'], [159, 'Glow In Dark White', 'D9D9D9'], [165, 'Neon Orange', 'EC4612'],
  [166, 'Neon Green', 'D2FC43'], [167, 'Reddish Orange', 'CA4C0B'], [220, 'Coral', 'FF698F'], [221, 'Trans-Light Green', '94E5AB'],
  [225, 'Dark Nougat', 'AD6140'], [0, '(Not Applicable)', 'CCCCCC'],
].map(([id, name, hex]) => ({ id, name, hex, common: COMMON_COLORS.has(id) }));

export function colorById(id) {
  return COLORS.find((c) => c.id === Number(id)) || null;
}
export function colorByName(name) {
  if (!name) return null;
  const n = String(name).toLowerCase();
  return COLORS.find((c) => c.name.toLowerCase() === n) || null;
}

// Coarse color family, used by the "rainbow" / color-family strategy.
export function colorFamily(name) {
  const n = (name || '').toLowerCase();
  if (!n || n.includes('not applicable')) return 'Mixed / Unknown';
  if (/glow|glitter|speckle|satin|opal|neon (orange|green)$/.test(n) && !n.startsWith('trans-neon')) return 'Special';
  if (n.startsWith('trans')) return 'Transparent';
  if (/pearl|chrome|metallic|metal |silver|gold|copper|brass/.test(n)) return 'Metallic';
  if (n.includes('gray') || n.includes('grey')) return 'Grays';
  if (n === 'black') return 'Black';
  if (n.includes('white')) return 'White';
  if (/tan|brown|nougat|sienna|umber|earth orange|rust/.test(n)) return 'Earth tones';
  if (/red|pink|magenta|coral|salmon/.test(n) && !n.includes('reddish orange')) return 'Reds & Pinks';
  if (n.includes('orange')) return 'Oranges';
  if (/yellow|lemon/.test(n) && !n.includes('yellowish green')) return 'Yellows';
  if (/green|lime|olive/.test(n)) return 'Greens';
  if (/blue|azure|turquoise|aqua/.test(n)) return 'Blues';
  if (/purple|lavender|violet/.test(n)) return 'Purples';
  return 'Other colors';
}

// Colors grouped by family in the order a person scans them, light to dark within each family.
const lightness = (hex) => { const v = parseInt(hex, 16); const r = (v >> 16) & 255; const g = (v >> 8) & 255; const b = v & 255; return 0.299 * r + 0.587 * g + 0.114 * b; };
export function colorGroups(colors = COLORS) {
  const order = ['White', 'Grays', 'Black', 'Reds & Pinks', 'Oranges', 'Yellows', 'Greens', 'Blues', 'Purples', 'Earth tones', 'Transparent', 'Metallic', 'Special', 'Other colors', 'Mixed / Unknown'];
  const by = new Map(order.map((f) => [f, []]));
  for (const c of colors) by.get(colorFamily(c.name))?.push(c);
  return order.map((f) => ({ family: f, colors: by.get(f).sort((a, b) => lightness(b.hex) - lightness(a.hex)) })).filter((g) => g.colors.length);
}

// Order matters: more specific patterns first.
const CATEGORY_PATTERNS = [
  [/technic.*(pin|axle)|^axle|\bpin\b/i, 'Technic Pins & Axles'],
  [/technic.*(beam|liftarm)|liftarm/i, 'Technic Beams'],
  [/technic.*gear|\bgear\b/i, 'Technic Gears'],
  [/technic/i, 'Technic Other'],
  [/wedge.*plate|plate.*wedge/i, 'Wedge Plates'],
  [/slope|roof tile/i, 'Slopes'],
  [/wedge/i, 'Wedges'],
  [/tile/i, 'Tiles'],
  [/plate/i, 'Plates'],
  [/brick.*(round|arch)|arch/i, 'Arches & Round Bricks'],
  [/brick/i, 'Bricks'],
  [/wheel|tire|tyre/i, 'Wheels & Tires'],
  [/window|door|glass|windscreen|windshield|fence|ladder/i, 'Windows, Doors & Fences'],
  [/hinge|clip|bar\b|bracket|turntable|joint/i, 'Hinges, Brackets & Clips'],
  [/cone|cylinder|dish|round|dome/i, 'Round Parts'],
  [/plant|flower|leaf|leaves|tree|stem/i, 'Plants'],
  [/animal|horse|dog|cat|bird|fish|dragon/i, 'Animals'],
  [/sticker|decal/i, 'Stickers'],
  [/panel|wall/i, 'Panels'],
  [/baseplate/i, 'Baseplates'],
  [/support|girder|crane|container|box|crate|barrel/i, 'Containers & Supports'],
];

export function inferCategory(name) {
  if (!name) return 'Miscellaneous';
  const fig = minifigPartType({ kind: 'part', item_no: '', name });
  if (fig) return MINIFIG_CATEGORY[fig];
  for (const [re, cat] of CATEGORY_PATTERNS) if (re.test(name)) return cat;
  return 'Miscellaneous';
}

// Broad "bulk sort" groups — good first-pass sorting for big piles.
export const COLOR_FAMILIES = ['Reds & Pinks', 'Oranges', 'Yellows', 'Greens', 'Blues', 'Purples', 'Earth tones', 'Grays', 'Black', 'White', 'Transparent', 'Metallic', 'Special'];
export const SIZE_CLASSES = ['Tiny', 'Small', 'Medium', 'Large', 'Odd shapes'];
export const BROAD = {
  Bricks: ['Bricks', 'Arches & Round Bricks'],
  Plates: ['Plates', 'Wedge Plates', 'Baseplates'],
  Tiles: ['Tiles'],
  'Slopes & Wedges': ['Slopes', 'Wedges'],
  Technic: ['Technic Pins & Axles', 'Technic Beams', 'Technic Gears', 'Technic Other'],
  'Minifigs & Accessories': ['Minifig Parts', 'Minifig Accessories', 'Minifig Heads', 'Minifig Torsos', 'Minifig Legs', 'Minifig Hair & Headgear', 'Minifig Weapons & Tools', 'Minifig Capes & Armor'],
  'Wheels & Vehicles': ['Wheels & Tires'],
  'Connectors & Hinges': ['Hinges, Brackets & Clips'],
  'Nature & Decor': ['Plants', 'Animals', 'Stickers'],
};
export const BROAD_GROUPS = () => [...Object.keys(BROAD), 'Specialty & Misc'];
export function broadGroup(category) {
  if (/^minifig/i.test(category || '')) return 'Minifigs & Accessories';
  for (const [group, cats] of Object.entries(BROAD)) if (cats.includes(category)) return group;
  return 'Specialty & Misc';
}

// Rough size class from the dimensions in a part name, e.g. "Plate 2 x 4".
export function sizeClass(name) {
  const m = /(\d+)\s*x\s*(\d+)(?:\s*x\s*(\d+))?/i.exec(name || '');
  if (!m) return 'Odd shapes';
  const studs = Number(m[1]) * Number(m[2]);
  if (studs <= 2) return 'Tiny (1-2 studs)';
  if (studs <= 4) return 'Small (3-4 studs)';
  if (studs <= 8) return 'Medium (5-8 studs)';
  return 'Large (9+ studs)';
}

// The most common parts, so naming/categorizing works offline without any API key.
export const COMMON_PARTS = {
  3001: 'Brick 2 x 4', 3002: 'Brick 2 x 3', 3003: 'Brick 2 x 2', 3004: 'Brick 1 x 2', 3005: 'Brick 1 x 1', 3622: 'Brick 1 x 3',
  3010: 'Brick 1 x 4', 3009: 'Brick 1 x 6', 3008: 'Brick 1 x 8', 2456: 'Brick 2 x 6', 3007: 'Brick 2 x 8', 3006: 'Brick 2 x 10',
  '3062b': 'Brick Round 1 x 1', 4070: 'Brick 1 x 1 with Headlight', 87087: 'Brick 1 x 1 with Stud on 1 Side',
  3024: 'Plate 1 x 1', 3023: 'Plate 1 x 2', 3623: 'Plate 1 x 3', 3710: 'Plate 1 x 4', 3666: 'Plate 1 x 6', 3460: 'Plate 1 x 8',
  3022: 'Plate 2 x 2', 3021: 'Plate 2 x 3', 3020: 'Plate 2 x 4', 3795: 'Plate 2 x 6', 3034: 'Plate 2 x 8', 3832: 'Plate 2 x 10',
  3031: 'Plate 4 x 4', 3032: 'Plate 4 x 6', 3035: 'Plate 4 x 8', 3958: 'Plate 6 x 6', 3036: 'Plate 6 x 8', 2420: 'Plate 2 x 2 Corner',
  4073: 'Plate Round 1 x 1', 15573: 'Plate 1 x 2 with 1 Stud (Jumper)', '3794b': 'Plate 1 x 2 with 1 Stud (Jumper)',
  '3070b': 'Tile 1 x 1', '3069b': 'Tile 1 x 2', 63864: 'Tile 1 x 3', 2431: 'Tile 1 x 4', 6636: 'Tile 1 x 6', 4162: 'Tile 1 x 8',
  '3068b': 'Tile 2 x 2', 26603: 'Tile 2 x 3', 87079: 'Tile 2 x 4', 98138: 'Tile Round 1 x 1',
  3040: 'Slope 45 2 x 1', '3040b': 'Slope 45 2 x 1', 3039: 'Slope 45 2 x 2', 3665: 'Slope Inverted 45 2 x 1', 3298: 'Slope 33 3 x 2',
  54200: 'Slope 30 1 x 1 x 2/3', 85984: 'Slope 30 1 x 2 x 2/3', 15068: 'Slope Curved 2 x 2', 11477: 'Slope Curved 2 x 1',
  2780: 'Technic Pin with Friction Ridges', 6558: 'Technic Pin Long with Friction Ridges', 43093: 'Technic Axle Pin with Friction Ridges',
  4274: 'Technic Pin 1/2', 3705: 'Technic Axle 4', 4519: 'Technic Axle 3', 32062: 'Technic Axle 2 Notched', 3713: 'Technic Bush',
  32523: 'Technic Beam 1 x 3 Thick', 32316: 'Technic Beam 1 x 5 Thick', 32524: 'Technic Beam 1 x 7 Thick', 3648: 'Technic Gear 24 Tooth',
  3626: 'Minifigure, Head', 973: 'Torso (Minifigure)', 970: 'Hips and Legs (Minifigure)',
};
export function commonPartName(no) {
  return COMMON_PARTS[String(no).trim().toLowerCase()] || COMMON_PARTS[String(no).trim()] || null;
}

// ---------------------------------------------------------------- minifig parts
// What kind of minifig part something is, from its number, its Rebrickable category or its name. null if it isn't one.
export const MINIFIG_TYPES = ['Heads', 'Torsos', 'Legs', 'Hair and headgear', 'Weapons and tools', 'Accessories', 'Capes, armor and backpacks'];
export const MINIFIG_CATEGORY = {
  Heads: 'Minifig Heads', Torsos: 'Minifig Torsos', Legs: 'Minifig Legs', 'Hair and headgear': 'Minifig Hair & Headgear',
  'Weapons and tools': 'Minifig Weapons & Tools', Accessories: 'Minifig Accessories', 'Capes, armor and backpacks': 'Minifig Capes & Armor',
};
const FIG_BY_NUMBER = [
  [/^(3626|28621)/, 'Heads'],
  [/^(973|76382|88585)/, 'Torsos'],
  [/^(970|971|972|3815|3816|3817|41879|16709)/, 'Legs'],
  [/^(3901|3624|3833|3834|3842|3844|30048|62810|62696|40233|40239|40240|40251|59363|85974|87990|92081|98385|99930)\b/, 'Hair and headgear'],
  [/^(522|50231|56630|2524|2587|3838|71015)\b/, 'Capes, armor and backpacks'],
];
const FIG_BY_WORD = [
  [/torso|upper body/i, 'Torsos'],
  [/\blegs?\b|\bhips\b|lower body|skirt/i, 'Legs'],
  [/\bhair\b|helmet|\bhats?\b|\bcap\b|headgear|headwear|headdress|\bhood\b|crown|tiara|bandana|turban|beanie|visor|\bwig\b|ponytail/i, 'Hair and headgear'],
  [/\bcape\b|cloak|neckwear|scarf|armou?r|\bvest\b|harness|backpack|jet ?pack|air ?tanks|shoulder pad/i, 'Capes, armor and backpacks'],
  [/sword|blaster|\bgun\b|lightsaber|\bbow\b|spear|\baxe\b|weapon|\bstaff\b|\bwand\b|shield|dagger|pistol|rifle|knife|hammer|wrench|crossbow|lance|halberd|trident|\bwhip\b|\bclub\b|katana|\btool\b|shovel|pickaxe/i, 'Weapons and tools'],
  [/(^|[^a-z])head([^a-z]|$)/i, 'Heads'],
  [/accessor|\bcup\b|\bmug\b|goblet|utensil|camera|phone|\bbook\b|\bflag\b|telescope|broom|\bkey\b|food|bottle|torch|lantern|coin|crystal|minifig|minifigure/i, 'Accessories'],
];
export function minifigPartType(item) {
  if (!item || (item.kind && item.kind !== 'part')) return null;
  const no = String(item.item_no || '').toLowerCase();
  for (const [re, t] of FIG_BY_NUMBER) if (re.test(no)) return t;
  const cat = String(item.category || '');
  const name = String(item.name || '');
  const looksFig = /minifig/i.test(cat) || /minifig|minifigure/i.test(name);
  if (/minifig/i.test(cat)) {
    if (/head(s)?\b(?!.*wear)/i.test(cat) && !/headwear|headgear/i.test(cat)) return 'Heads';
    if (/upper body|torso/i.test(cat)) return 'Torsos';
    if (/lower body|legs/i.test(cat)) return 'Legs';
    if (/headwear|headgear|hair/i.test(cat)) return 'Hair and headgear';
    if (/weapon|tool/i.test(cat)) return 'Weapons and tools';
    if (/cape|armor|neckwear|hipwear/i.test(cat)) return 'Capes, armor and backpacks';
  }
  if (/headlight|head ?lamp/i.test(name)) return null;
  for (const [re, t] of FIG_BY_WORD) {
    if (!re.test(name)) continue;
    // Bare words like "Head" or "Key" only count when it's clearly a minifig part.
    if ((t === 'Heads' || t === 'Accessories' || t === 'Weapons and tools') && !looksFig && !/^(head|minifig)/i.test(name)) {
      if (t !== 'Weapons and tools' || /technic|brick|plate|tile/i.test(name)) continue;
    }
    return t;
  }
  return looksFig ? 'Accessories' : null;
}

// The category used for sorting: minifig parts get their own specific categories.
export function partCategory(item) {
  const fig = minifigPartType(item);
  if (fig) return MINIFIG_CATEGORY[fig];
  return item.category || inferCategory(item.name);
}
