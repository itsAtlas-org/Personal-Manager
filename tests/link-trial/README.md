# The link trial

A small app that two people start at the same time, each on their own computer. It joins the two and finds
out what works best between them. It isn't part of PM and is never released: it is how the parts of a link
between two PMs get chosen, by measuring them in the homes where they will be used.

It compares:

- **Ways of connecting**: iroh with a public relay to meet at, iroh with no helper from either side, and WebRTC.
  Each one is timed, pinged, and filled for five seconds in both directions.
- **Ways of keeping one document the same**: Yjs, Loro and Automerge, each through its ProseMirror binding. The
  same typing goes through each: one person alone, both at once, both while apart. A library that ends with
  two different documents is out, whatever its numbers.

Then there is a text to type in together, once for each library, and a first try at showing both people a line
that they both changed while apart. The libraries never say that by themselves.

Content goes straight from computer to computer or not at all (`../../link`). Both people can allow the helper
instead.

## Parts

| Folder | What |
|---|---|
| `../../link` | The connection itself, made to stay |
| `engine` | The four ways, the measuring, the journal of drops and returns |
| `page` | What one sees, and the documents |
| `src-tauri` | The window. It holds no keys and stores nothing but results a person saves |
| `net` | Two homes, their routers and the internet, simulated on one Linux computer |

## Run it

```sh
cd page && npm ci
npm test                 # the libraries, a clash, the measuring, over a pretend link
npm run pretend          # the page alone, in two tabs of a browser, with made-up connection numbers
npm run app              # the app for this system
```

```sh
cd engine && cargo build --features headless
sudo ../net/try.sh one home         # two usual routers
sudo ../net/try.sh two strict 60    # two routers that can't be passed; hold 60 s and cut the path meanwhile
```

`.github/workflows/link-trial.yml` runs the tests, builds the app for three systems and lets GitHub's computers
find each other over the real internet.

## What it can't tell

Times of a library are those of the computer it ran on. Between two real homes, the routers decide whether a
direct connection is possible at all; a different Wi-Fi or a phone's hotspot can turn out otherwise.
