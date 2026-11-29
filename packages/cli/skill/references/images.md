# Images: the user's photos, logos and screenshots on a slide

A picture is a file in the deck's `assets/` folder that a slide imports. The build puts
it inside the one `.html` (so the deck works offline), the dev server serves it while
you work, and `eject` gives the file back.

## Add a picture the user gave you

Never copy a camera photo into the deck as it is: it is often several megabytes (every
byte ends up in the built file), it may be stored on its side, and it records where,
when and with which camera it was taken. Run `image add` instead:

```bash
liebstoeckel image add ~/Downloads/IMG_2041.jpg --name counter --dir <deck> --json
```

```jsonc
{
  "ok": true,
  "path": "assets/counter.webp",
  "import": "import counter from \"../assets/counter.webp\";",
  "element": "<Image src={counter} alt=\"TODO: what the picture shows\" width={360} height={480} />",
  "width": 1920, "height": 2560,          // the picture's own pixels, after promotion
  "bytes": 418204, "type": "image/webp",
  "from": { "type": "jpeg", "bytes": 4412893, "width": 3024, "height": 4032 },
  "unchanged": false                       // true: the same picture was already there
}
```

It reads the type from the bytes (JPEG, PNG, WebP, GIF as its first frame), turns the
picture upright, caps the long edge at 2560 px, writes WebP (PNG when it has
transparency) of at most 1.5 MB, and drops the metadata. Then put the `import` line at
the top of the slide and the `element` where the picture goes.

Refusals carry a `code`; follow the `error` sentence:

| `code` | what to do |
|---|---|
| `svg` | SVG needs no conversion: copy it into `assets/` and import it |
| `heic` | ask the user for a JPEG (on a Mac: `sips -s format jpeg in.heic --out out.jpg`) |
| `not_an_image`, `unsupported`, `unreadable` | the file is not a usable picture: ask for another |
| `too_many_pixels`, `too_large` | the picture is too big even for promotion: ask for a smaller one |
| `file_exists` | another picture already has that name: pass `--name <other>` |
| `not_a_deck` | pass `--dir <deck>` |

## Show it

```tsx
import { Image } from "@liebstoeckel/components"; // MDX needs no import for Image
import counter from "../assets/counter.webp";

<Image src={counter} alt="Loaves cooling on the bakery counter" width={560} height={420} focus="50% 30%" />
```

- **`alt` is required.** Write what the picture shows, in a short sentence, for people
  who cannot see it (and for when it cannot load). Replace the `TODO` from `image add`.
  Use `alt=""` only for a purely decorative picture.
- `width` / `height` are canvas pixels on the 1280x720 slide. The frame keeps that shape.
- `fit="cover"` (default) fills the frame and crops what does not fit, around `focus`
  (CSS `object-position`: `"50% 30%"` keeps the upper middle, `"left top"`, ...).
  `fit="contain"` shows the whole picture inside the frame.
- `zoom` (1 to 4, with `fit="cover"`) enlarges the picture in its frame around `focus`:
  `zoom={2}` shows half as much of it. A crop made by hand in the dashboard writes `fit`,
  `focus` and `zoom` together; a layout's `image` and a layer picture take the same keys.
- `rounded` rounds the corners.
- A plain `<img src={counter} alt="..." />` works too.

Layout slides have places for a picture, taking the same imported value:

```tsx
import { ImageSlide, TitleSlide } from "@liebstoeckel/components";
import counter from "../assets/counter.webp";

<TitleSlide title="Fresh from the oven" image={{ src: counter, alt: "Loaves on the counter" }} />
<TitleSlide title="Fresh from the oven" image={{ src: counter, alt: "", placement: "background", focus: "50% 30%" }} />
<ImageSlide title="Six bakers, one oven" caption="Saturday, 5 am" image={{ src: counter, alt: "The bakers at the oven" }} />
```

`TitleSlide`'s picture goes beside the title (the default) or behind it under a shade of the
brand's background; `ImageSlide` is one picture as the slide, with an optional title and
caption. `fit: "contain"` keeps a logo whole.

In MDX, a Markdown image with a relative path is imported for you:

```mdx
![Loaves cooling on the bakery counter](../assets/counter.webp)
```

## Rules

- **No outside URLs** (`<img src="https://...">`, `url(https://...)`, `![](https://...)`):
  the deck would need a connection to show it, and the other server sees who opens the
  deck. `build --check` names each one as a warning with `code: "outside_url"`; download
  the file and `image add` it.
- **Logos:** PNG with transparency (kept as PNG) or SVG (copied as it is). A logo as JPEG
  gets a box around it.
- **Where:** always `assets/` (it is in the deck's `"files"`, so the built file's
  embedded source carries it). `build` warns when a file the deck uses is left out of
  `"files"`.
- A picture the user sent only so you can read it (a chart to transcribe, a screenshot
  of notes) does not go into the deck unless they ask for it.
- **Cloud decks:** `push --source` and `dev --live` carry the deck's pictures (JPEG, PNG,
  WebP) both ways. A picture prepared with `image add` is stored as it is; a camera photo
  is stored as a cleaned copy and the folder keeps the original. A GIF, a HEIC photo or a
  file whose name says another format is refused with `code: "image_refused"` and every
  such file in `details.images`: run `image add` on it and import the new file. A cloud
  deck holds up to 60 pictures, 20 MB together.
