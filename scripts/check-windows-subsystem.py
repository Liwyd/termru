"""Check that a Windows PE executable uses the GUI subsystem."""

import argparse
import io
import struct
import unittest
from pathlib import Path
from typing import BinaryIO


GUI_SUBSYSTEM = 2
SUBSYSTEM_OFFSET = 68


def read_subsystem(executable: BinaryIO) -> int:
    dos_header = executable.read(64)
    if len(dos_header) != 64 or dos_header[:2] != b"MZ":
        raise ValueError("missing or truncated DOS header")
    pe_offset = struct.unpack_from("<I", dos_header, 60)[0]
    if pe_offset < len(dos_header):
        raise ValueError("PE header overlaps the DOS header")

    executable.seek(pe_offset)
    pe_header = executable.read(24)
    if len(pe_header) != 24 or pe_header[:4] != b"PE\0\0":
        raise ValueError("missing or truncated PE signature and COFF header")
    optional_size = struct.unpack_from("<H", pe_header, 20)[0]
    optional_header = executable.read(optional_size)
    if len(optional_header) != optional_size or optional_size < 2:
        raise ValueError("missing or truncated PE optional header")

    magic = struct.unpack_from("<H", optional_header)[0]
    minimum_size = {0x10B: 96, 0x20B: 112}.get(magic)
    if minimum_size is None:
        raise ValueError(f"unrecognized PE optional header magic 0x{magic:04x}")
    if optional_size < minimum_size:
        raise ValueError("PE optional header is too short")
    return struct.unpack_from("<H", optional_header, SUBSYSTEM_OFFSET)[0]


def check_gui(executable: BinaryIO) -> None:
    subsystem = read_subsystem(executable)
    if subsystem != GUI_SUBSYSTEM:
        raise ValueError(f"expected Windows GUI subsystem ({GUI_SUBSYSTEM}), found {subsystem}")


def synthetic_pe(magic: int = 0x20B, subsystem: int = GUI_SUBSYSTEM) -> bytearray:
    pe_offset = 128
    optional_offset = pe_offset + 24
    optional_size = 224 if magic == 0x10B else 240
    image = bytearray(optional_offset + optional_size)
    image[:2] = b"MZ"
    struct.pack_into("<I", image, 60, pe_offset)
    image[pe_offset:pe_offset + 4] = b"PE\0\0"
    struct.pack_into("<H", image, pe_offset + 20, optional_size)
    struct.pack_into("<H", image, optional_offset, magic)
    struct.pack_into("<H", image, optional_offset + SUBSYSTEM_OFFSET, subsystem)
    return image


class SubsystemTests(unittest.TestCase):
    def test_accepts_gui_in_both_pe_formats(self):
        for magic in (0x10B, 0x20B):
            with self.subTest(magic=hex(magic)):
                check_gui(io.BytesIO(synthetic_pe(magic=magic)))

    def test_rejects_console(self):
        with self.assertRaisesRegex(ValueError, "expected Windows GUI subsystem.*found 3"):
            check_gui(io.BytesIO(synthetic_pe(subsystem=3)))

    def test_rejects_invalid_signatures_and_offsets(self):
        for offset in (0, 60, 128):
            with self.subTest(offset=offset):
                image = synthetic_pe()
                image[offset:offset + 4] = bytes(4)
                with self.assertRaises(ValueError):
                    check_gui(io.BytesIO(image))

    def test_rejects_truncated_headers(self):
        image = synthetic_pe()
        for endpoint in (63, 151, len(image) - 1):
            with self.subTest(endpoint=endpoint):
                with self.assertRaises(ValueError):
                    check_gui(io.BytesIO(image[:endpoint]))

    def test_rejects_ambiguous_optional_headers(self):
        with self.assertRaisesRegex(ValueError, "unrecognized PE optional header magic"):
            check_gui(io.BytesIO(synthetic_pe(magic=0x107)))
        image = synthetic_pe()
        struct.pack_into("<H", image, 148, 70)
        with self.assertRaisesRegex(ValueError, "optional header is too short"):
            check_gui(io.BytesIO(image))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_mutually_exclusive_group(required=True)
    modes.add_argument("executable", nargs="?", type=Path, help="Windows application")
    modes.add_argument("--self-test", action="store_true", help="run the synthetic PE tests")
    args = parser.parse_args()
    if args.self_test:
        suite = unittest.defaultTestLoader.loadTestsFromTestCase(SubsystemTests)
        return int(not unittest.TextTestRunner().run(suite).wasSuccessful())

    try:
        with args.executable.open("rb") as executable:
            check_gui(executable)
    except (OSError, ValueError) as error:
        parser.exit(1, f"{args.executable}: {error}\n")

    print(f"{args.executable}: Windows GUI subsystem ({GUI_SUBSYSTEM})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
