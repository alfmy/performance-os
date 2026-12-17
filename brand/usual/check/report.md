# Usual: check

**3 fail, 6 warn, 15 pass**

## FAIL
- [imagery] with an image model the brand needs at least 3 pictures: the symbol as a lit object, the key picture of the brand world, and one photograph or product (found 0).
- [imagery] no symbol3d picture: the real symbol, rendered as a lit object from logo/png/symbol.png.
- [board] the real logo is on 0 photographed things on the board (none); four is the floor with an image model. Shoot blank things this business owns and paint the logo on with .placed (references/image.md).

## WARN
- [pixels] the favicon is thin at 16 px (50% of the shape survives). Look at it in a tab.
- [measured] lockup (board/lockup.png) has no grain (0.21; film grain is 0.6 to 3). Put the grain class on its root.
- [measured] app1 (tiles/dashboard.png) has no grain (0.05; film grain is 0.6 to 3). Put the grain class on its root.
- [measured] app3 (tiles/skins.png) has no grain (0.13; film grain is 0.6 to 3). Put the grain class on its root.
- [board] app0, app1, app2, app3: printed matter floating on a colour. With an image model it is pasted on a photographed wall or lies on a photographed surface (.pasted, references/image.md).
- [review] review.blind is empty: the blind test has not been recorded.

## PASS
- [strategy] one idea, 6 words: "Each player against their own usual."
- [colour] the brand colour #C8F031 (lime) is clear of all 4 competitors (nearest: KINEXON Sports, distance 35.7).
- [colour] #0D1202 on #F4F7EE (text): 17.55
- [colour] #0D1202 on #C8F031 (text): 14.45
- [colour] #F4F7EE on #0D1202 (text): 17.55
- [colour] #C8F031 on #0D1202 (text): 14.45
- [colour] #0D1202 on #D0B4FF (text): 10.55
- [colour] #C8F031 on #344100 (large): 8.39
- [logo] the symbol has 34 points.
- [logo] the wordmark's letters are redrawn, not typed.
- [pixels] the favicon has its own ground plate.
- [pixels] the logo holds at its minimum size of 72 px (60% survives).
- [gradients] "Bib" is defined in full (linear, grain 0.28).
- [gradients] "Floodlight" is defined in full (radial, grain 0.32).
- [gradients] "First session" is defined in full (mesh, grain 0.3).
