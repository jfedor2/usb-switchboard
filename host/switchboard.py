#!/usr/bin/env python3
# Copyright (c) 2026 Jacek Fedorynski
# SPDX-License-Identifier: MIT
"""Controls the USB switchboard: a library for test scripts, and a command
line tool.

    switchboard.py list
    switchboard.py status
    switchboard.py attach CHANNEL PORT   connect, then power on (like plugging in)
    switchboard.py detach CHANNEL        power off, then disconnect (like unplugging)
    switchboard.py connect CHANNEL PORT  just the data lines (PORT 0: disconnect)
    switchboard.py disconnect CHANNEL    just the data lines, the power stays as it is
    switchboard.py power CHANNEL on|off  just the device's VBUS (CHANNEL 0: all)
    switchboard.py led CHANNEL on|off
    switchboard.py follow CHANNEL on|off its power follows its port's VBUS (CHANNEL 0: all)
    switchboard.py off                   everything detached
    switchboard.py bootloader            reboot the Pico into its USB bootloader

--serial picks a board when there's more than one (see list). Channels are
1-12, ports 1-16 (numbered on the board).

From Python:

    import switchboard
    with switchboard.open() as sb:
        sb.attach(3, 5)
        print(sb.status())

On Linux it uses /dev/hidraw directly (needs read/write access, see the udev
rule in README.md); elsewhere, or if it's installed, the hidapi module
("pip install hidapi").
"""

import argparse
import builtins
import dataclasses
import glob
import os
import struct
import sys
import time
import zlib

VID = 0xCAFE
PID = 0xBAE2

# firmware/src/protocol.h
REPORT_ID = 1
REPORT_SIZE = 63
PROTOCOL_VERSION = 1
PAYLOAD_OFFSET = 4
PAYLOAD_SIZE = 55
CRC_OFFSET = 59

CHANNELS = 12
PORTS = 16

CMD_GET_STATUS = 1
CMD_CONNECT = 2
CMD_POWER = 3
CMD_LED = 4
CMD_ALL_OFF = 5
CMD_BOOTLOADER = 6
CMD_FOLLOW = 7

RESULTS = {
    0: "ok",
    1: "bad CRC",
    2: "bad protocol version",
    3: "unknown command",
    4: "bad argument",
    5: "port in use by another channel",
    6: "channel's expander doesn't answer",
    7: "no request yet",
}

FLAG_EFUSE_FAULT = 0x01
FLAG_EFUSE_FAULT_LATCHED = 0x02
CH_PRESENT = 0x01
CH_POWER = 0x02
CH_LED = 0x04
CH_FAULT = 0x08
CH_FAULT_LATCHED = 0x10
CH_FOLLOW = 0x20


class Error(Exception):
    pass


class CommandError(Error):
    def __init__(self, result):
        self.result = result
        super().__init__(RESULTS.get(result, "result %d" % result))


@dataclasses.dataclass
class Channel:
    number: int
    port: int  # 0: disconnected
    present: bool  # its expander answers
    power: bool
    led: bool
    fault: bool  # overcurrent now
    fault_latched: bool  # ... or since the faults were last cleared
    follow: bool = False  # its power follows its port's VBUS (follow())


@dataclasses.dataclass
class Status:
    firmware: str
    rail_mv: int
    efuse_fault: bool
    efuse_fault_latched: bool
    port_vbus: list  # port_vbus[n - 1]: port n has VBUS
    channels: list  # channels[n - 1]: channel n


def pack(command, seq, payload=b"", version=PROTOCOL_VERSION):
    assert len(payload) <= PAYLOAD_SIZE
    data = bytes([version, command, seq, 0]) + payload.ljust(PAYLOAD_SIZE, b"\0")
    return data + struct.pack("<I", zlib.crc32(data))


def unpack(report):
    if len(report) < REPORT_SIZE:
        raise Error("short response (%d bytes)" % len(report))
    report = bytes(report[:REPORT_SIZE])
    if struct.unpack("<I", report[CRC_OFFSET:])[0] != zlib.crc32(report[:CRC_OFFSET]):
        raise Error("response has a bad CRC")
    if report[0] != PROTOCOL_VERSION:
        raise Error("protocol version %d, expected %d" % (report[0], PROTOCOL_VERSION))
    return report[1], report[2], report[3], report[PAYLOAD_OFFSET:CRC_OFFSET]


def parse_status(payload):
    rail_mv, flags, port_vbus, n = struct.unpack_from("<HBHB", payload, 2)
    channels = []
    for i in range(n):
        port, f = payload[8 + 2 * i], payload[9 + 2 * i]
        channels.append(Channel(i + 1, port, bool(f & CH_PRESENT), bool(f & CH_POWER), bool(f & CH_LED),
                                bool(f & CH_FAULT), bool(f & CH_FAULT_LATCHED), bool(f & CH_FOLLOW)))
    return Status("%d.%d" % (payload[0], payload[1]), rail_mv, bool(flags & FLAG_EFUSE_FAULT),
                  bool(flags & FLAG_EFUSE_FAULT_LATCHED), [bool(port_vbus >> i & 1) for i in range(PORTS)], channels)


# Transports: send(report) writes a feature report (without the ID),
# receive() reads one.

def _ioc(direction, nr, size):
    return direction << 30 | size << 16 | ord("H") << 8 | nr


class HidrawTransport:
    """Linux /dev/hidrawN"""

    def __init__(self, path):
        import fcntl
        self._fcntl = fcntl
        self.fd = os.open(path, os.O_RDWR)

    def send(self, report):
        buf = bytearray([REPORT_ID]) + report
        self._fcntl.ioctl(self.fd, _ioc(3, 0x06, len(buf)), buf)  # HIDIOCSFEATURE

    def receive(self):
        buf = bytearray([REPORT_ID]) + bytearray(REPORT_SIZE)
        n = self._fcntl.ioctl(self.fd, _ioc(3, 0x07, len(buf)), buf, True)  # HIDIOCGFEATURE
        if n < 0:
            raise Error("reading the feature report failed")
        return bytes(buf[1:])

    def close(self):
        os.close(self.fd)


class HidapiTransport:
    def __init__(self, path):
        import hid
        self.dev = hid.device()
        self.dev.open_path(path)

    def send(self, report):
        if self.dev.send_feature_report(bytes([REPORT_ID]) + report) < 0:
            raise Error("writing the feature report failed")

    def receive(self):
        data = self.dev.get_feature_report(REPORT_ID, REPORT_SIZE + 1)
        return bytes(data[1:])

    def close(self):
        self.dev.close()


def _hidraw_devices():
    for d in sorted(glob.glob("/sys/class/hidraw/hidraw*")):
        props = {}
        try:
            with builtins.open(os.path.join(d, "device", "uevent")) as f:
                for line in f:
                    k, _, v = line.strip().partition("=")
                    props[k] = v
        except OSError:
            continue
        # HID_ID=0003:0000CAFE:0000BAE2
        parts = props.get("HID_ID", "").split(":")
        if len(parts) == 3 and int(parts[1], 16) == VID and int(parts[2], 16) == PID:
            yield "/dev/" + os.path.basename(d), props.get("HID_UNIQ", "")


def _hidapi_devices():
    import hid
    for d in hid.enumerate(VID, PID):
        if d.get("usage_page") in (None, 0, 0xFF00):
            yield d["path"], d.get("serial_number") or ""


def _use_hidapi():
    try:
        import hid  # noqa: F401
        return True
    except ImportError:
        if not sys.platform.startswith("linux"):
            raise Error("needs the hidapi module here: pip install hidapi")
        return False


def devices():
    """(path, serial number) of every board"""
    return list(_hidapi_devices() if _use_hidapi() else _hidraw_devices())


def open(serial=None):
    """The board, or the one with that serial number if there's more than one."""
    found = [d for d in devices() if serial is None or d[1] == serial]
    if not found:
        raise Error("no USB switchboard found" + (" with serial number %s" % serial if serial else ""))
    if len(found) > 1:
        raise Error("more than one USB switchboard, pick one with --serial: " + ", ".join(s for _, s in found))
    path = found[0][0]
    return Switchboard(HidapiTransport(path) if _use_hidapi() else HidrawTransport(path))


class Switchboard:
    def __init__(self, transport):
        self.transport = transport
        self.seq = int.from_bytes(os.urandom(1), "little")

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.close()

    def close(self):
        self.transport.close()

    def request(self, command, payload=b""):
        self.seq = (self.seq + 1) & 0xFF
        self.transport.send(pack(command, self.seq, payload))
        cmd, seq, result, reply = unpack(self.transport.receive())
        if (cmd, seq) != (command, self.seq):
            raise Error("response to another request (command %d, sequence %d)" % (cmd, seq))
        if result != 0:
            raise CommandError(result)
        return reply

    def status(self, clear_faults=False):
        return parse_status(self.request(CMD_GET_STATUS, bytes([int(clear_faults)])))

    def connect(self, channel, port):
        """Just the data lines; port 0 disconnects."""
        self.request(CMD_CONNECT, bytes([channel, port]))

    def disconnect(self, channel):
        self.connect(channel, 0)

    def power(self, channel, on):
        """The device's VBUS; channel 0: all of them."""
        self.request(CMD_POWER, bytes([channel, int(on)]))

    def led(self, channel, on):
        self.request(CMD_LED, bytes([channel, int(on)]))

    def attach(self, channel, port):
        """Like plugging the device into the port: data lines first, then power."""
        self.connect(channel, port)
        self.power(channel, True)

    def detach(self, channel, settle=0.2):
        """Like unplugging it: power off, then (after settle seconds, for the
        device's capacitors to discharge) the data lines."""
        self.power(channel, False)
        time.sleep(settle)
        self.disconnect(channel)

    def all_off(self):
        """Everything detached; following ends."""
        self.request(CMD_ALL_OFF)

    def follow(self, channel, on=True):
        """The channel's power follows the VBUS on the port it's connected to,
        like a device on a hub's port (channel 0: all). power() ends it."""
        self.request(CMD_FOLLOW, bytes([channel, int(on)]))

    def bootloader(self):
        try:
            self.request(CMD_BOOTLOADER, b"BOOT")
        except OSError:
            pass  # it may be gone before the response is read


def format_status(st):
    out = ["firmware %s, 5 V rail %.2f V%s" % (
        st.firmware, st.rail_mv / 1000,
        ", eFuse FAULT" if st.efuse_fault else (", eFuse fault since last cleared" if st.efuse_fault_latched else ""))]
    out.append("ports with VBUS: " + (" ".join(str(i + 1) for i, v in enumerate(st.port_vbus) if v) or "none"))
    for c in st.channels:
        if not c.present:
            out.append("channel %2d: expander not answering" % c.number)
            continue
        state = ["port %2d" % c.port if c.port else "disconnected", "power on" if c.power else "power off"]
        if c.follow:
            state.append("following the port's VBUS")
        if c.led:
            state.append("LED on")
        if c.fault:
            state.append("OVERCURRENT")
        elif c.fault_latched:
            state.append("overcurrent since last cleared")
        out.append("channel %2d: %s" % (c.number, ", ".join(state)))
    return "\n".join(out)


def main(argv=None):
    ap = argparse.ArgumentParser(
        description="Controls the USB switchboard: connects each of its 12 channels (a device or hub\n"
                    "plugged into the board) to any of its 16 ports (a host, or a hub's port cabled\n"
                    "back to the board), and switches each channel's power.",
        epilog="""examples:
  switchboard.py status
  switchboard.py attach 3 5        plug channel 3 into port 5
  switchboard.py detach 3          unplug
  switchboard.py connect 3 7       connect just the data lines without changing power
  switchboard.py follow 3 on       power channel 3 when its connected port has VBUS
  switchboard.py power 3 off       turn channel power off
  switchboard.py off               detach everything

"switchboard.py COMMAND -h" explains a command.""",
        formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--serial", help="the board's serial number, if there's more than one (see list)")
    sub = ap.add_subparsers(dest="cmd", required=True, metavar="COMMAND")

    def command(name, help_, description=None):
        return sub.add_parser(name, help=help_, description=description or help_[0].upper() + help_[1:] + ".")

    def channel(p, all_=False):
        p.add_argument("channel", type=int, metavar="CHANNEL",
                       help="1-12" + (", or 0 for all of them" if all_ else ""))

    def port(p):
        p.add_argument("port", type=int, metavar="PORT", help="1-16")

    def state(p):
        p.add_argument("state", choices=["on", "off"], metavar="on|off")

    command("list", "the boards connected, with their serial numbers")
    p = command("status", "firmware version, 5 V rail, which ports have VBUS, and each channel's state")
    p.add_argument("--clear", action="store_true", help="clear the latched faults after showing them")
    p = command("attach", "plug a channel into a port: the data lines, then power",
                "Plugs a channel into a port, like plugging a device in: the data lines are switched to "
                "the port, then the power is turned on. Any port the channel was on before is "
                "disconnected first.")
    channel(p)
    port(p)
    p = command("detach", "unplug a channel: power off, then the data lines",
                "Unplugs a channel, like unplugging a device: the power is turned off, then after 0.2 s "
                "(for the device's capacitors) the data lines are disconnected.")
    channel(p)
    p = command("connect", "switch just a channel's data lines to a port",
                "Switches a channel's data lines to a port (0: disconnects them) without touching its "
                "power, so moving a powered channel isn't a power cycle. Break before make: the old "
                "port is disconnected first. A port takes one channel at a time.")
    channel(p)
    p.add_argument("port", type=int, metavar="PORT", help="1-16, or 0 to disconnect")
    p = command("disconnect", "disconnect just a channel's data lines; its power stays as it is")
    channel(p)
    p = command("power", "turn a channel's power on or off (ends following)")
    channel(p, all_=True)
    state(p)
    p = command("led", "turn a channel's LED on or off")
    channel(p, all_=True)
    state(p)
    p = command("follow", "make a channel's power follow its port's VBUS, or stop",
                "Makes a channel's power follow the VBUS the board senses on the port it's connected "
                "to, as a device plugged into that port would be powered by it: on 5 ms after VBUS "
                "appears, off 2 ms after it goes, off while disconnected. \"off\" stops following and "
                "leaves the power as it is; the power and off commands also stop it.")
    channel(p, all_=True)
    state(p)
    command("off", "detach every channel and stop following")
    command("bootloader", "reboot the board's Pico into its USB bootloader (BOOTSEL), for new firmware")
    args = ap.parse_args(argv)

    try:
        if args.cmd == "list":
            for path, serial in devices():
                print(serial or "(no serial number)", path)
            return 0
        with open(args.serial) as sb:
            if args.cmd == "status":
                print(format_status(sb.status(args.clear)))
            elif args.cmd == "attach":
                sb.attach(args.channel, args.port)
            elif args.cmd == "detach":
                sb.detach(args.channel)
            elif args.cmd == "connect":
                sb.connect(args.channel, args.port)
            elif args.cmd == "disconnect":
                sb.disconnect(args.channel)
            elif args.cmd == "power":
                sb.power(args.channel, args.state == "on")
            elif args.cmd == "led":
                sb.led(args.channel, args.state == "on")
            elif args.cmd == "follow":
                sb.follow(args.channel, args.state == "on")
            elif args.cmd == "off":
                sb.all_off()
            elif args.cmd == "bootloader":
                sb.bootloader()
    except Error as e:
        print("error:", e, file=sys.stderr)
        return 1
    except PermissionError as e:
        print("error: %s (see the udev rule in README.md)" % e, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
