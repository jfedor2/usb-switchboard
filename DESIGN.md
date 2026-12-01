# USB Switchboard hardware design

## Topology

- 16 **buses**, each a D+/D- pair. They connect through 16 vertical micro-B receptacles on the board and ordinary
  A-to-micro-B cables.
- 12 **client channels**, each with a USB-A receptacle. A device or a hub plugs into a channel,
  and the channel connects its D+/D- to any one of the 16 buses, or to none.
- Software makes sure at most one channel is on a given bus and that hubs
  don't end up plugged into themselves.
- Each channel can switch its device's VBUS (from the board's 5 V, with a
  current limit) independently.

## Client channel (12 copies)

| Part | Function | LCSC |
|---|---|---|
| 2 x WCH CH448F | 8:1 D+/D- switch each, commons joined, so 16:1 | C2912958 |
| TI TCA9554PWR | I2C I/O expander driving the switches and the power switch | C477924 |
| TI TPS2553DBVR | 5 V load switch for the device's VBUS, ~1.3 A limit, fault output | C55266 |
| U-A-24DD-W-10 | vertical USB-A receptacle, as on the v5-v7 boards | C2689978 |

CH448F, from the WCH CH440/CH442/CH443/CH444/CH445/CH448 datasheet (v3B):

- Dual 8:1 switch (X and Y channels, separate enables XEN#/YEN#, shared
  SEL2..0). X carries D+, Y carries D-. Both enables are tied together per
  chip, and only one of the two chips in a channel is enabled at a time, so
  there is only ever one switch in series with the signal.
- Supplied from 5 V. At 3.3 V supply its on-resistance at full speed signal
  levels gets too high (about 23 ohm at 2 V), at 5 V it's 5-11 ohm over the
  0-3.4 V range. 400 MHz bandwidth.
- The logic inputs are independent of the supply voltage, so 3.3 V control
  from the expander is fine (VIH 2.2 V).
- Ground is only the exposed pad ("pin 0"), pad 25 of the KiCad footprint.
- Each bus sees one switched-off CH448F pin per channel, 6-10 pF each, so up
  to ~120 pF with 12 channels. Acceptable at full speed and low speed (FS
  edges are specified up to 20 ns), but it's the reason not to add many more
  channels to one board, and why this can't do high speed.

TCA9554 port assignment:

| Pin | Signal | Default at power-up (pins are inputs) |
|---|---|---|
| P0-P2 | SEL0-SEL2 of both CH448F | 10k pull-down |
| P3 | EN# of CH448F A (ports 1-8) | 10k pull-up: off |
| P4 | EN# of CH448F B (ports 9-16) | 10k pull-up: off |
| P5 | TPS2553 EN (device power) | 10k pull-down: off |
| P6 | TPS2553 FAULT# (input) | 10k pull-up |
| P7 | channel LED, active low | off |

So everything is disconnected and unpowered until the controller says
otherwise, including while the Pico is booting.

The TCA9554's pins have pull-ups of their own while they're inputs (100k
typical, to its 3.3 V), so the pull-downs are 10k: that puts EN and the
SELs at about 0.3 V, under the TPS2553's 0.66 V for low and the CH448F's
input low level. With 100k pull-downs they'd sit at about 1.65 V, which
turns the TPS2553 on (it's on from 1.1 V). Driven high, a 10k pull-down
takes 0.33 mA.

TPS2553: R\_ILIM = 20k gives a 1.2-1.375 A current limit (datasheet), enough
for a bus-powered hub with a few devices. 0.1 uF + 1 uF on IN, 22 uF + 0.1 uF
on OUT.

## Controller (Raspberry Pi Pico)

| Pico pin | Use |
|---|---|
| GP0/GP1 | I2C0 SDA/SCL: channels 1-6, TCA9554 addresses 0x20-0x25 |
| GP2/GP3 | I2C1 SDA/SCL: channels 7-12, TCA9554 addresses 0x20-0x25 |
| GP4-GP19 | VBUS sense of the 16 ports (22k/33k dividers), see the port table |
| GP20 | FLT# of the power input's eFuse (open drain, use the RP2040's pull-up) |
| GP22 | INT# of all expanders (wired-OR, 10k pull-up) |
| GP26 (ADC0) | 5 V rail monitor (22k/33k divider) |
| VSYS | 5 V through a B5819W Schottky, so the Pico's own USB doesn't back-feed the rail |
| 3V3 | 3.3 V for the expanders and pull-ups |

The bus VBUS sense lets software see which buses have power (for example
whether a hub has powered a port). A channel can follow it: a device on a hub's port then
gets power when the hub powers that port and loses it when the hub loses
power. Can also be used to find
which ports are cabled to which hub.

## Power

- 5 V in through a USB-C receptacle (HRO TYPE-C-31-M-12, C165948), power
  only. 5.1k from each CC to GND makes the board a plain sink, so the source
  gives it 5 V and whatever current it offers (up to 3 A), without PD. The
  CC lines aren't read, so the board doesn't know how much that is.
- Then a TI TPS259531 eFuse (C2155674, WSON-8):
  - Soft start: 100 nF on dVdt sets 0.42 V/ms, 5 V in about 12 ms, so
    charging the board's roughly 530 uF takes about 0.22 A. Without it a
    USB-C source sees a near short at attach (the spec allows 10 uF).
  - Current limit: 510 ohm on ILM, about 4 A (2000 / RILM + 0.04 A).
  - Undervoltage: 22k/10k on EN/UVLO, on at 3.8 V, off at 3.5 V.
  - Overvoltage: the output is clamped at 5.7 V.
  - Retries by itself after a fault. FLT# goes to GP20.
  - No reverse-current blocking.
- After the eFuse: SMAJ5.0A TVS, 470 uF 16 V bulk, 22 uF and 100 nF.
- J2: a backup 5 V input, a 2-pin 2.54 mm header footprint (not assembled)
  straight on the 5 V rail, so without soft start, current limit or clamp.
  Observe polarity: the TVS conducts on reverse polarity, which only helps
  if the supply limits current. Don't use it with USB-C plugged in too: the
  eFuse doesn't block reverse current, so J2 would feed the USB-C source.
- Budget: 12 channels at up to ~1.3 A each in the worst case, realistically
  under 3 A. A 5 V 3 A USB-C supply is a reasonable choice. Observe polarity: the
  TVS conducts on reverse polarity, which only helps if the supply limits
  current.
- The CH448Fs (5 V) draw up to ~0.6 mA each with 3.3 V logic levels on their
  inputs, so ~15 mA total. The expanders are on the Pico's 3.3 V.

## Upstream facing port map

| Port | Connector | Switch (CH448F) | Channel (SEL2..0) | VBUS sense |
|---|---|---|---|---|
| 1 | J10 | A | 2 | GP6 |
| 2 | J11 | A | 3 | GP7 |
| 3 | J12 | A | 0 | GP4 |
| 4 | J13 | A | 1 | GP5 |
| 5 | J14 | A | 4 | GP8 |
| 6 | J15 | A | 5 | GP9 |
| 7 | J16 | A | 6 | GP10 |
| 8 | J17 | A | 7 | GP11 |
| 9 | J18 | B | 5 | GP17 |
| 10 | J19 | B | 4 | GP16 |
| 11 | J20 | B | 7 | GP19 |
| 12 | J21 | B | 6 | GP18 |
| 13 | J22 | B | 3 | GP15 |
| 14 | J23 | B | 2 | GP14 |
| 15 | J24 | B | 1 | GP13 |
| 16 | J25 | B | 0 | GP12 |

