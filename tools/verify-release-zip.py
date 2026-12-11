#!/usr/bin/env python3
"""Verify every portable ZIP member against the clean electron-builder directory."""
import argparse
import hashlib
import json
from pathlib import Path
from zipfile import ZipFile


def digest_stream(stream):
    return hashlib.file_digest(stream, 'sha256').hexdigest()


def digest_file(path):
    with path.open('rb') as stream:
        return digest_stream(stream)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('archive', type=Path)
    parser.add_argument('directory', type=Path)
    parser.add_argument('manifest', type=Path)
    args = parser.parse_args()
    if (args.directory / 'resources' / 'app.asar.unpacked' / 'data').exists():
        raise SystemExit('Static data was unpacked')
    source = {file.relative_to(args.directory).as_posix(): file
              for file in args.directory.rglob('*') if file.is_file()}
    with ZipFile(args.archive) as archive:
        members = archive.infolist()
        names = {member.filename for member in members}
        if not source or names != source.keys() or len(names) != len(members):
            raise SystemExit(f'ZIP entries differ from build directory: {sorted(names ^ source.keys())}')
        files = []
        for member in sorted(members, key=lambda entry: entry.filename):
            file = source[member.filename]
            expected = digest_file(file)
            with archive.open(member) as stream:
                actual = digest_stream(stream)
            if actual != expected or member.file_size != file.stat().st_size:
                raise SystemExit(f'Bytes changed: {member.filename}')
            files.append({'path': member.filename, 'size': member.file_size, 'sha256': actual})
    result = {'file': args.archive.name, 'size': args.archive.stat().st_size,
              'sha256': digest_file(args.archive), 'fileCount': len(files), 'files': files}
    args.manifest.write_text(json.dumps(result, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(f'{len(files)} files verified, {result["size"]} bytes, sha256={result["sha256"]}')


if __name__ == '__main__':
    main()
