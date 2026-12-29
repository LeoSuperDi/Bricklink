# BrickVault

A Mac app for your LEGO collection. It combines:

- **Add pieces from photos.** Drop in as many photos as you like (iPhone photos too), use the webcam, or type numbers. Brickognize identifies each photo. Everything lands in one list: pick colors, fix what's wrong, and add it all with one button. Tick **Also sell these on BrickLink** to put them up for sale at the same time.
- **The usual version, marked.** When a photo could be several versions of a minifig, the one with the most BrickLink listings is marked **Most listed**, and a part's most common color comes first (needs BrickLink keys).
- **Seller dashboard.** What to do next, sales for today, yesterday, the last 7 and 30 days, a 30-day chart built from bricks, and the room left in your drawers.
- **Syncs with BrickLink by itself.** Every 10 minutes while the app is open: orders come in, your listings go out. See [Your BrickLink store](#your-bricklink-store).
- **Find or do anything.** Command K finds any piece, drawer or page, and runs commands: type what you want, like "sell" or "back up". Command 1 to 7 opens a page, `/` searches the list, the arrow keys walk through it, and Escape closes the side panel. See [Finding your way around](#finding-your-way-around).
- **Storage set up by Claude, in your words.** Tell Claude what cabinets you have and how you want them sorted. You see the plan first (new cabinets, what goes where, how many drawers), ask for changes, then say yes and get the list of moves.
- **Fees you've paid.** BrickLink, PayPal and other fees by month, and what you kept after them.
- **Price check.** What any set, minifig or part sells for on BrickLink, and part out a set into your inventory (uses BrickLink's set contents, no other keys needed).
- **Updates itself.** Each build is posted as a GitHub Release; the app checks for a newer one on launch and every 6 hours (or BrickVault → Check for Updates…), downloads it and restarts. Keep the app in Applications.
- **An organizer that tells you where things go.** Each time you add something, BrickVault shows you which cabinet and drawer to put it in, based on the sorting style you picked.
- **The parts catalog built in.** Every part, minifig and set (65,000+ parts, 17,000+ minifigs, 28,000+ sets) and LEGO element ids, so typing a number or a name finds it with no key and no internet.
- **Claude.** Ask questions about your collection, like "where are my red 1×2 plates?". Claude can tag damage and move items for you, and it can check a photo for damage and color.
- **Damage tracking.** Mark pieces as damaged (scratched, cracked, bite marks, yellowed, and so on) and set how bad the damage is. Damaged pieces go to their own area (a repair bin or a whole cabinet) and count for less in your value totals.

Everything stays on your Mac. Your keys are encrypted with the macOS Keychain, and you can encrypt everything else too (Settings › Security).

---

## Finding your way around

| In the sidebar | What's there |
|---|---|
| **Dashboard** | *Today*: what to do next, sales and drawer space. *Ask Claude*: questions about your collection. |
| **Add pieces** | Photos, webcam or numbers, in one list. |
| **Inventory** | Everything you own, with filters. Click a column title to sort. |
| **Orders** | *Sales*, *Purchases* and *Fees*. |
| **Store** | *For sale*: your BrickLink store. *Price check*: what anything sells for. |
| **Storage** | *Drawers*: what's in each one. *Set up*: tell Claude how you want it, or pick a style yourself. *Stickers*: labels to print. Your cabinets are listed underneath, with how full each one is. |
| **Settings** | *Accounts*, *Selling*, *Pieces*, *Files and backups*, *Security* and *Advanced*. |

### Commands

Press Command K and type. These are the commands (everyday words like "upload", "sell" or "backup" find them too):

- **Pieces:** Add pieces, Show damaged pieces, Show unsorted pieces, Show minifigs, Show sets, Show pieces not for sale, Price check
- **Selling:** Sell more pieces, Sync BrickLink now, Prices and discounts, Check all prices, Messages to buyers, New sale, New purchase, Fees, Add a fee
- **Storage:** Set up my storage with Claude, Change sorting style, Add a cabinet, Add a bin or box, Print stickers
- **This Mac:** Back up everything, Back up now, Restore a backup, Files on this Mac, Turn on encryption
- **Other:** Ask Claude, Connect PayPal, Settings

Type "ask claude" and a question, and it's filled in on the Ask Claude tab for you to send. Commands open the same page or window as the button. None of them deletes anything or sends a message.

---

## Install on your MacBook

### Option A: download a built app (no coding)

1. On GitHub, open this repo and click **Releases** (on the right). Each build is posted there.
2. Under the newest release, download the installer for your Mac:
   - **BrickVault-…-arm64.dmg** for M1, M2, M3, M4 and later. (Apple menu, About This Mac: the Chip line starts with "Apple".)
   - **BrickVault-…-x64.dmg** for Intel Macs.
3. Double-click the `.dmg`. A window opens: drag the **BrickVault** icon onto the **Applications** folder next to it. Then eject the installer (the eject button next to "Install BrickVault" in Finder's sidebar).
4. The app isn't signed with a paid Apple Developer ID, so the first time you open it, **right-click the app, choose Open, then click Open**.
   - If macOS says the app "is damaged", run this once in Terminal, then open the app again:
     ```
     xattr -cr /Applications/BrickVault.app
     ```
5. From then on the app updates itself when a new build is posted.

To make a new build by hand: click **Actions**, then **Build macOS app**, then **Run workflow** (about 10 minutes).

### Option B: build it yourself

You need [Node.js 22+](https://nodejs.org).

```bash
git clone <this repo> && cd Bricklink
npm install
npm start            # run the app right away
npm run dist:mac     # or build BrickVault.dmg into ./dist
```

---

## Connections (Settings › Accounts)

| Service | What it powers | Cost |
|---|---|---|
| **Brickognize** | Identifying parts, sets and minifigs from photos | Free, no key needed |
| **Claude** | Setting up your storage, Ask Claude, and photo checks for damage and color | Pay as you go: [console.anthropic.com](https://console.anthropic.com/) |
| **BrickLink** | Price guide for parts, sets and minifigs | Free: [register a consumer](https://www.bricklink.com/v2/api/register_consumer.page), then create an access token for IP `0.0.0.0` |
| **PayPal** | Filling in the real PayPal fee on each sale. It only looks; it can't send or refund money. | Free, needs a PayPal Business account |

Every key is optional. Without any keys, scanning, storage and organizing still work.

### The built-in parts catalog

BrickVault ships with a full catalog of parts, minifigs and sets, plus LEGO element ids (the 6 or 7 digit number on LEGO bags and in instruction part lists, which tells you the part and the color). On the **Add pieces** page, type a number (`3001`, `75192`, `4211398`) or words (`plate 1x2`, `minifig head smile`) and it's found offline. The catalog comes from [Rebrickable's free downloads](https://rebrickable.com/downloads/), which use BrickLink's numbers for most parts, and each build of the app refreshes it (`npm run catalog`).

**It updates itself once a day** while the app is open (`src/dailycatalog.js`). Rebrickable's daily lists tell the app which part and set numbers are new. With BrickLink connected, the app asks BrickLink about each one and keeps BrickLink's name, category and year. New minifigures come from BrickLink only: it numbers each series in order, so the app asks for the next numbers. This uses at most 500 of the day's BrickLink lookups. BrickLink's own numbers for new printed parts, and the first figure of a brand-new series, can't be worked out this way: those come in when you look one up, add BrickLink's files, or get a new version of the app.

Rebrickable gives many parts numbers of its own that BrickLink doesn't use. BrickLink's come first in every search, anything only Rebrickable has is marked **Not in BrickLink's list**, and Rebrickable's minifigure numbers are left out. **Update now** is in **Settings › Advanced**.

BrickLink's own catalog is built in too, from BrickLink's Catalog Download files, so BrickLink's exact numbers (like `sw0002` for minifigs and `3626cpb0300` for printed heads) are found first, with their theme and year. To use a newer copy than the one in the app: sign in on bricklink.com, open [Catalog Download](https://www.bricklink.com/catalogDownload.asp), download Parts, Minifigures and Sets as a **Tab-Delimited File** with **Include Year** ticked (XML works too), and add the files in **Settings › Advanced**.

To update the built-in copy for a new version of the app: `node scripts/build-bricklink.mjs Parts.txt Minifigures.txt Sets.txt`.

With BrickLink keys (below), the app also uses BrickLink's API: BrickLink's full color list is loaded once a day, every lookup is saved to your BrickLink catalog, and Add pieces shows the colors each part was actually made in.

### Colors

The color picker is sorted by family (white, grays, black, reds and pinks, oranges, yellows, greens, blues, purples, earth tones, transparent, metallic, special), light to dark within each family. Once you type a part number it shows only the colors that part was made in. **Show all colors** shows all 118 BrickLink colors, and you can search them by name.

### Pictures

Parts, minifigs and sets show BrickLink's picture in the right color, on the Add pieces page, Inventory, the drawers on the Storage page, move lists and orders. Pictures are saved on your Mac after the first time, so they also work offline. You can add your own photo to any piece (Inventory, then the piece, then **Add my photo**), and the photo you scanned is kept unless you turn that off in Settings.

---

## How the organizer works

1. **Set up your storage.** On the **Storage** page, open **Set up** and tell Claude, in your own words, what you have and how you want it: "I have two 44-drawer cabinets and a shelf. Keep minifigures apart, plates by color." Claude makes a plan with the cabinets to add and what goes where. Ask for changes until it's right. Nothing changes until you press **Use this plan**, which adds the cabinets and shows what to move. This needs a Claude key, and each plan costs a little. You can also do it yourself on the **Drawers** tab: add a cabinet with a grid of drawers (they're named A1, A2…), plus any single bins, boxes, shelves or cases. You can give each one a maximum number of pieces. Give damaged pieces their own area: mark a single bin as the **repair bin**, or mark a whole cabinet as the **damaged area**, where damaged pieces are sorted into its drawers like everything else. Only damaged pieces go there, and they never go anywhere else.
2. **Or pick a sorting style yourself** (Storage › Set up › **Or pick a style yourself**). It recommends the style that fits your collection and drawers best and explains why, and each style lists what it's best for, its strengths, its downsides and the storage it needs. Claude can explain it further too. The styles:
   - By part category (the classic BrickLink-seller setup)
   - By color
   - Category, then color
   - Rainbow (color families)
   - By exact part
   - Bulk sort (about 10 broad groups)
   - By size
   - Keep sets together
   - By theme
   - Minifig parts by type (heads, torsos, legs, hair and headgear, weapons and tools, accessories, capes and armor)
   - Complete minifigs, one slot each (loose minifig parts still go by type)
   - Mixed bins, sort as they pile up: throw everything into a mixed bin. When one kind of piece reaches a count you pick (20 by default), the Drawers tab lists it under **Ready to take out** with the empty drawer to move it into. After that, new pieces of that kind go straight to their drawer. A "kind" can be the part category, the exact part, or the minifig part type.

   If your collection is mostly minifigs, an empty Storage page has a **Sample setup for minifigs** under **Use a sample**: a display frame with one slot per figure, a drawer cabinet for minifig parts by type, a case for everything else, and a repair bin. Cabinets can also take only one kind of minifig part, such as a drawer cabinet just for heads.
3. **Scan or add a piece.** BrickVault picks a drawer in this order:
   1. If it's damaged, it goes to the damaged area (and only there). If the damaged area is a cabinet, the steps below pick a drawer inside it.
   2. If you already have that exact part in that color, it goes in the same drawer.
   3. If a drawer has a **pinned rule** that matches (for example, "Technic pins" or "Blue only"), it goes there.
   4. If a drawer is already labeled for that group and has room, it goes there. With mixed bins, everything else goes in the mixed bin.
   5. Otherwise, the next empty drawer gets labeled for that group (including when the last one fills up).
   If cabinets have their own rules, steps 4 and 5 try the most specific cabinet that takes the piece first.
   Pieces in the same condition stay together: "Plates, good condition" and "Plates, new" get their own drawers, and pieces marked plain "used" go in the main drawer. Conditions are New, Like new, Good, Fair, Poor and Used. You can turn this off in Settings.
4. **Give one cabinet its own rules** (optional, at the bottom of Storage › Set up). Each cabinet can have its own sorting style and take only certain pieces: a size, a kind of part, a color family, a category or a theme. For example, a small-parts case that takes only tiny pieces and sorts them by exact part, next to a big cabinet sorted by category. A piece goes to the most specific cabinet that takes it.
5. **Switch styles any time.** BrickVault shows a printable list of what to move, and it keeps each group in the drawer where most of it already is, so you move as little as possible.
6. **Print numbered stickers** on the Stickers tab of the Storage page. You get a PDF for Avery 5160, 5167 and 5163 (US Letter), Avery L7160 and L7651 (A4), or plain paper with cut lines. Number drawers by their names (A1), by counting up (1, 2, 3) or by cabinet and drawer (1-01), and optionally rename the drawers in the app to match. Each sticker can show what goes in the drawer, which cabinet it's in and dots for the colors inside. You can skip stickers you've already used on a sheet. Print at 100% scale.

## Orders, tracking and labels

The **Orders** page keeps track of what you sell and what you buy.

- **Sales** go through New, Paid, Packed, Shipped and Delivered. Each order has a pick list showing which drawer each piece is in, with a box to tick as you take it out. When the order ships, the pieces come out of your inventory (once, even if you go back a step), and cancelling a shipped order puts them back.
- **Purchases** go through Ordered, Shipped and Received. When you mark one received, every piece is added to your inventory and you get the list of which drawer each goes in.
- **Tracking**: type the tracking number and the carrier is worked out from it (UPS, USPS, FedEx, DHL, Royal Mail, Canada Post, Correos de México), with a link to track it. Anything else links to 17TRACK.
- **Labels**: print an address label with your return address (Settings › Selling), the buyer's name and address, and a scannable barcode of the tracking number. Sizes: 4 × 6 in thermal label, US Letter, A4, or Avery 5163. You can also print a packing slip with pictures and the drawer each piece comes from. These are address labels, not postage: buy postage from your carrier as usual.
- **BrickLink**: with BrickLink keys, **Get BrickLink orders** brings in your BrickLink orders and matches each piece to your inventory. Changing a BrickLink order's status or tracking number in BrickVault also updates it on BrickLink.

### Fees

The **Fees** tab on the Orders page adds up what you paid each month to BrickLink, to PayPal and cards, and for anything else, and shows what you kept after fees. (What you paid for the pieces and postage isn't in it.)

- Amounts marked "about" are estimates. They're used until you type the real ones, in the order itself or with **Add a fee**.
- A BrickLink bill or a PayPal total you add for a month replaces that month's estimates, so nothing is counted twice.
- With PayPal connected, its real fees are filled in for you. A sale whose payment can't be told apart from another keeps its estimate.

## Your BrickLink store

The **Store** page runs your BrickLink store from BrickVault. The first time, it walks you through three steps: connect your account, choose what to sell, then check it and send.

- **Sell pieces** by ticking the box when you add them, with **Sell more pieces** on the Store page, or one at a time from Inventory. Lots already in your BrickLink store are matched to your pieces, and the ones BrickVault doesn't have can be brought in.
- **Prices follow the 6-month sold average** for that exact part, color and condition, from BrickLink's price guide. You can count each sale once (the default) or weight sales by how many pieces they had. A single sale far from the rest is left out, so one odd sale can't skew the price. You can still set your own price on any lot.
- **Rising prices are followed and highlighted:** when the sales of the last 30 days are clearly higher than the 6-month average (by 15% or more, with at least 2 recent sales), the lot is priced from the recent sales instead, so it isn't sold at what it was worth months ago. Those lots are highlighted in green with a **Rising** tag, and the **Rising** filter lists them. The days, the percentage and the number of sales can be changed under **Prices and discounts › More options**, or this can be turned off.
- **Messages to buyers:** write a message once for each condition (New, Good, Fair…) and for damaged pieces. It's added to every matching lot on BrickLink.
- **Colors that never sold are ignored.** If nothing sold in that color and condition in the last 6 months, or the part was never made in that color, its price data isn't used. The lot keeps its price and shows under **Needs a look**.
- **Discounts are done in BrickVault**, not on BrickLink. They're all under **Prices and discounts**: a + or − on all auto prices, a discount per condition (Good, Fair, Poor…), the damage discount for damaged pieces, and a store sale with an end date. The result is sent to BrickLink as the lot's price, and BrickLink's own store sale is set back to 0. Each lot shows how its price was worked out.
- **Price jumps:** minifigs (or parts and sets, if you choose) are flagged when their 6-month average rises by 20% or more, or when even the cheapest one for sale is well above what they sold for. A listed one keeps its old price, and a new one isn't put up for sale, until you choose its price. A big price drop waits for you too.
- **Sync:** **Check and send** reads your store, then shows every lot that would be added, updated or removed before anything is sent. Changes go one lot at a time, with the quantity sent as a difference, the way BrickLink expects. Pieces in sales that haven't shipped are taken off BrickLink, and new BrickLink orders are fetched before every sync so their pieces aren't put back up for sale. Each lot carries its drawer and a "BV#" number in BrickLink's private remarks, so a sync that's cut off never makes a lot twice, and duplicate lots are pointed out.
- **Automatic sync:** check and send the first changes yourself. After that, every 10 minutes while the app is open, BrickVault reads your store, brings in new orders, and sends your changes. It stops and asks you first if a sync would remove a lot of listings (more than 5, and over a fifth of your store). The bottom right corner of the window shows how it's going. You can turn it off under **Prices and discounts › More options** on the Store page.
- **Every day** while the app is open, prices are checked. BrickVault counts its BrickLink lookups and stops before the daily limit (BrickLink allows 5,000 a day; you can lower it in Settings › Advanced).

## Other features

- **Inventory filters**: parts, sets or minifigs, damaged or not, condition, for sale or not, and pieces with no drawer yet.
- **Price check** (on the Store page): what a set, minifig or part sells for on BrickLink, new and used, and whether you already own it.
- **Part out**: adds every part from a set to your inventory (using BrickLink's set contents) and files each one in its drawer.
- **Backups** (Settings › Files and backups): one is made every day and the last 14 are kept on this Mac. You can go back to any of them. They're on this Mac only, so now and then use **Back up everything** to save a copy somewhere else, with a password if you like. Neither one includes the photos you took: copy those yourself from the folder shown under Files on this Mac. You can also save your list as a spreadsheet (CSV) or a BrickLink file (XML, for wanted lists and mass upload). **Restore from a file** asks whether to add the file to what you have or replace everything, and backs up what you have first. After going back or restoring, nothing is sent to BrickLink until you check it.
- **Files on this Mac**: how much space your data, photos and pictures take, with buttons to clear what you don't need.
- **Encryption** (Settings › Security): scrambles your inventory, buyers' names and addresses, photos, keys and backups on this Mac. You get a recovery code first. Write it down somewhere that isn't this Mac: without it, nobody can open your data if the Mac is replaced or its Keychain refuses.

## Development

```bash
npm run web   # the same app in your browser at http://127.0.0.1:4321 (data in ./data)
npm test
```

Code layout:

- `electron/main.js` is the Mac app window.
- `src/server.js` handles the app's internal requests.
- `src/organizer.js` is the sorting engine.
- `src/partsdb.js` is the built-in parts catalog and the BrickLink catalog import. `scripts/build-catalog.mjs` rebuilds `assets/catalog/catalog.json.gz`, and `src/dailycatalog.js` updates it once a day in the app.
- `src/integrations.js` talks to Brickognize and BrickLink.
- `src/store.js` runs the BrickLink store (pricing and sync), `src/orders.js` the orders, and `src/autosync.js` the automatic sync.
- `electron/updater.js` checks GitHub Releases and updates the app.
- `src/claude.js` handles the assistant and photo analysis.
- `public/` is the interface.
