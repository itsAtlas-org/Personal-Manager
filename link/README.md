# pm-link

One encrypted connection between two devices. It is what PM's links will stand on: phone and laptop, and
later two people who share documents. It knows nothing of documents or of PM. `src-tauri/src/linked/run.rs` is
what uses it.

```rust
let (link, invite, mut events) = Link::invite(config, relay).await?;   // show `invite` to the other person
let (link, mut events) = Link::join(config, invite).await?;            // on the other device
link.send(Channel::Live, bytes).await?;                                // refused unless the link is open
```

## What it promises

- **Direct only, unless both say otherwise.** Two devices need a helper to find each other (a relay). With
  `Policy::DirectOnly`, which is the default, content moves only on a path straight from device to device.
  When that path goes, nothing is sent, and the link keeps trying. `Policy::RelayAllowed` counts only if both
  devices chose it.
- **The relay is cut off, not just unused.** iroh has no way of telling it to stop using a relay, so every byte
  for a relay goes through a small proxy of ours on this device (`valve.rs`). While a link is open it is shut,
  and no line to the relay exists. `Stats::relay_while_open` counts what got through: it has to be zero.
- **Encrypted from end to end** (TLS 1.3 in QUIC, X25519 with ML-KEM-768). A relay sees which two keys talk,
  when, and how much; never what.
- **An invite works once**, for a day, and proves itself bound to the encrypted session. Both devices then show
  the same six digits, for people who want to check that nobody sits in between.
- **A key of its own for every link**, made from the device's key, so that two people can't find out that they
  both know this device. The caller hands the device's key in, because keys live in the system's key store.
- **Names go to this device's own name servers only.** iroh would fall back to public ones; that is off.
- **It always says why.** `Status` holds a reason for every moment in which nothing moves.

## For a phone

`pause`, `resume` and `network_changed` are there for a system that puts apps to sleep, `Net::keep_alive`
sets how often an idle link makes a sound, and everything builds without cmake or aws-lc.

After `network_changed` an open link that gets no answer for two seconds is given up. The device that joined
then calls again at once. The one that made the invite can't call, so after its own change of network the link
is back once the other side has noticed too, within 15 seconds.

`send` returning Ok means that the message was taken, not that it arrived: what is on its way when a path dies
is lost. Whoever syncs has to wait for the other side's answer.

## Tests

`cargo test --features trial` runs two links and a relay on this computer. The feature adds messages that may
pass the relay before a link opens; PM must never switch it on.

It builds for Android as it is. Android doesn't tell iroh of a change of network, so the app has to call
`network_changed`, and the link belongs in the process that has PM's window: iroh reads the name servers through
it. Other systems notice by themselves, also a VPN that comes or goes (`link.rs`, `notice`).

`around()` says whether this device has a VPN on, or a private network such as Meshnet or Tailscale, so that an app
can say what to try. In made-up networks a private network connected at once, with a VPN on as well. A VPN alone let no
direct way through on either side, and the link was back seconds after it was off.

Whether a direct path is found depends on both networks, and on the door that a router happens to give out. So
two devices that met and found none, or lost the one they had, try again after 15 seconds with a new socket each, then after 30, 60 and
120.

Tried besides: simulated homes with a path that is cut, pairs of computers on the internet, and a simulated
phone. Not yet: an outside review of the protocol, IPv6, and a mobile network.
