// Offline catalog knowledge: common BrickLink colors and part-category inference.
// Full color/category lists come from Rebrickable when a key is configured.

export const COLORS = [
  [11, 'Black', '212121'], [1, 'White', 'FFFFFF'], [86, 'Light Bluish Gray', 'A0A5A9'],
  [85, 'Dark Bluish Gray', '6C6E68'], [5, 'Red', 'C91A09'], [3, 'Yellow', 'F2CD37'],
  [7, 'Blue', '0055BF'], [6, 'Green', '237841'], [88, 'Reddish Brown', '582A12'],
  [2, 'Tan', 'E4CD9E'], [69, 'Dark Tan', '958A73'], [4, 'Orange', 'FE8A18'],
  [36, 'Bright Green', '4B9F4A'], [34, 'Lime', 'BBE90B'], [80, 'Dark Green', '184632'],
  [63, 'Dark Blue', '0A3463'], [153, 'Dark Azure', '078BC9'], [156, 'Medium Azure', '36AEBF'],
  [42, 'Medium Blue', '5A93DB'], [62, 'Bright Light Blue', '9FC3E9'], [59, 'Dark Red', '720E0F'],
  [47, 'Dark Pink', 'C870A0'], [104, 'Bright Pink', 'E4ADC8'], [24, 'Purple', '81007B'],
  [89, 'Dark Purple', '3F3691'], [157, 'Medium Lavender', 'AC78BA'], [154, 'Lavender', 'E1D5ED'],
  [103, 'Bright Light Yellow', 'FFF03A'], [110, 'Bright Light Orange', 'F8BB3D'],
  [68, 'Dark Orange', 'A95500'], [28, 'Nougat', 'D09168'], [90, 'Light Nougat', 'F6D7B3'],
  [150, 'Medium Nougat', 'AA7D55'], [120, 'Dark Brown', '352100'], [115, 'Pearl Gold', 'AA7F2E'],
  [95, 'Flat Silver', '898788'], [77, 'Pearl Dark Gray', '575857'], [12, 'Trans-Clear', 'FCFCFC'],
  [17, 'Trans-Red', 'C91A09'], [19, 'Trans-Yellow', 'F5CD2F'], [15, 'Trans-Dark Blue', '0020A0'],
  [14, 'Trans-Light Blue', 'AEEFEC'], [20, 'Trans-Green', '84B68D'], [18, 'Trans-Neon Orange', 'FF800D'],
  [16, 'Trans-Neon Green', 'F8F184'], [13, 'Trans-Black', '635F52'], [0, '(Not Applicable)', 'CCCCCC'],
].map(([id, name, hex]) => ({ id, name, hex }));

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
  if (n.startsWith('trans')) return 'Transparent';
  if (n.includes('pearl') || n.includes('chrome') || n.includes('metallic') || n.includes('silver') || n.includes('gold')) return 'Metallic';
  if (n.includes('gray') || n.includes('grey')) return 'Grays';
  if (n === 'black') return 'Black';
  if (n === 'white') return 'White';
  if (n.includes('tan') || n.includes('brown') || n.includes('nougat')) return 'Earth tones';
  if (n.includes('red') || n.includes('pink') || n.includes('magenta')) return 'Reds & Pinks';
  if (n.includes('orange')) return 'Oranges';
  if (n.includes('yellow')) return 'Yellows';
  if (n.includes('green') || n.includes('lime') || n.includes('olive')) return 'Greens';
  if (n.includes('blue') || n.includes('azure') || n.includes('turquoise')) return 'Blues';
  if (n.includes('purple') || n.includes('lavender') || n.includes('violet')) return 'Purples';
  return 'Other colors';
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
export const COLOR_FAMILIES = ['Reds & Pinks', 'Oranges', 'Yellows', 'Greens', 'Blues', 'Purples', 'Earth tones', 'Grays', 'Black', 'White', 'Transparent', 'Metallic'];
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
