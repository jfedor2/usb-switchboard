# USB Switchboard

This repository contains PCB design files, firmware and host software for a USB testing and development board that lets you rewire a pool of hosts and devices programmatically.

![USB Switchboard](images/usb-switchboard.jpg)

It has 12 downstream facing ports and 16 upstream facing ports and lets you make a connection between any of them from your PC. This allows for automated testing of multiple configurations without having to manually plug and unplug USB cables. Everything is controlled from the PC through a Raspberry Pi Pico soldered onto the switchboard PCB.

![Web UI screenshot](images/web-ui.png)

Say you're working on a device with a USB host port and you want to run a test suite on it with 10 different devices. Or maybe you want to see if your host application handles USB hubs properly. Wire the hub into the switchboard and you can then programmatically plug the hub into your host device and plug any subset of devices also on the switchboard into the hub. Wire more than one hub into the switchboard and you can nest them.

The switchboard lets you control VBUS on each downstream facing port separately from the D+/D- lines and it detects VBUS on upstream facing ports, so you can make one automatically follow the other.

For hardware details see [DESIGN.md](DESIGN.md) and the [schematic](usb-switchboard-schematic.pdf).

Repository contents:

- [kicad](kicad): KiCad files for the board
- [manufacturing](manufacturing): Gerber and BOM/CPL files you can use to order the board from JLCPCB
- [firmware](firmware): firmware for the controller Pico soldered on top of the switchboard
- [host](host): Python library and command line tool that lets you reconfigure the board from your PC
- [web-ui](web-ui): a web application that lets you define what's plugged into which port and then visually set the desired topology (see screenshot above)

## Preparation

Flash the [usb\_switchboard.uf2](https://github.com/jfedor2/usb-switchboard/releases/latest/download/usb_switchboard.uf2) firmware file onto a Rasbperry Pi Pico the usual way: hold the BOOTSEL button while connecting the Pico to your computer. A drive named "RPI-RP2" should appear. Copy the UF2 file to that drive.

Solder the Pico onto the USB Switchboard PCB.

Connect the Pico to your PC.

Connect a USB power supply to the Type C port on the switchboard. All devices plugged into the switchboard are powered from this port.

## Usage

`host/switchboard.py` needs Python 3.7+. On Linux it uses `/dev/hidraw`
directly, with nothing to install; elsewhere, or if it's installed, the
`hidapi` module (`pip install hidapi`). On Linux the user needs access to the
device (you can put `host/70-usb-switchboard.rules` in /etc/udev/rules.d/ to
give the logged in user access).

```
switchboard.py list                  list connected switchboards
switchboard.py status                show current connections and power state
switchboard.py attach CHANNEL PORT   connect, then power on (like plugging in)
switchboard.py detach CHANNEL        power off, then disconnect (like unplugging)
switchboard.py connect CHANNEL PORT  just the data lines, the power stays as it is
switchboard.py disconnect CHANNEL    just the data lines, the power stays as it is
switchboard.py power CHANNEL on|off  just the device's VBUS
switchboard.py led CHANNEL on|off    LED next to the downstream facing port
switchboard.py follow CHANNEL on|off make channel power follows its port's VBUS
switchboard.py off                   detach everything
switchboard.py bootloader            reboot the Pico into its USB bootloader
```

"Channels" are the downstream facing ports, "ports" are the upstream facing ports.

`--serial` picks a board when there's more than one.

Python API:

    import switchboard
    with switchboard.open() as sb:
        sb.attach(3, 5)
        st = sb.status()
        print(st.port_vbus[5 - 1], st.channels[3 - 1])

Moving a powered channel to another port with `connect` switches its data
lines without a power cycle; to make it look like a replug, `detach` and
`attach`.

## Limitations

- The switchboard PCB can't handle High Speed USB so you can't route High Speed devices through it if the host also supports High Speed. If the host only supports Full Speed then it's fine (the High Speed device will operate at Full Speed).
- In some cases even a Full Speed device can have issues while routed through the switchboard, even though it works when plugged directly into the same host. A device with a transmitter/receiver that's marginal to begin with can be pushed over the edge by the additional wiring.

## License

Software licensed under the MIT license.

PCB design licensed under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). 

PCB design uses [Type-C.pretty](https://github.com/ai03-2725/Type-C.pretty) by [ai03-2725](https://github.com/ai03-2725).
