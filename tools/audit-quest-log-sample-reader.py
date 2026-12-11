"""Local-only sample reader for audit-quest-log-sample.js. Stdout is an internal pipe.
Only a validated EFT logical notification name is readable. Mode reads are opt-in
and limited to the latest timestamped session. This helper never writes files.
"""
import base64
import datetime
import json
import os
import pathlib
import re
import stat
import sys

STAMP = r'(\d{4}\.\d{1,2}\.\d{1,2}_\d{1,2}-\d{1,2}-\d{1,2})_\d+(?:\.\d+)+'
PREFIX = re.compile(r'^' + STAMP + r' ')
SESSION = re.compile(r'^log_' + STAMP + r'$')
NOTIFICATION = re.compile(r'^push-notifications_\d+\.log$', re.ASCII)
MODE = {'application_000.log', 'backend_000.log'}


def timestamp(match):
    try:
        return datetime.datetime.strptime(match[1], '%Y.%m.%d_%H-%M-%S')
    except (TypeError, ValueError):
        return None


def logical(name):
    if '/' in name or '\\' in name or ':' in name or '\x00' in name:
        return None
    prefix = PREFIX.match(name)
    if prefix:
        if not timestamp(prefix):
            return None
        name = name[prefix.end():]
    return name if NOTIFICATION.fullmatch(name) or name in MODE else None


def checked(path):
    # lstat every component, including the root's ancestors. Reject all Windows
    # reparse points (not only symlinks/junctions detectable by Node's lstat).
    for part in [*reversed(path.parents), path]:
        info = part.lstat()
        if stat.S_ISLNK(info.st_mode) or getattr(info, 'st_file_attributes', 0) & 0x400:
            raise ValueError('reparse point')
    return info


def sample(root, include_mode=False):
    root = pathlib.Path(os.path.abspath(root))
    if not stat.S_ISDIR(checked(root).st_mode):
        raise ValueError('root is not directory')
    sessions = []
    for path in root.iterdir():
        matched = SESSION.fullmatch(path.name)
        dt = timestamp(matched) if matched else None
        if not dt:
            continue
        try:
            if stat.S_ISDIR(checked(path).st_mode):
                sessions.append((dt, path))
        except ValueError:
            continue
    sessions.sort(key=lambda entry: (entry[0], entry[1].name))
    out, reads = {}, []
    newest = sessions[-1][1] if sessions else None
    for _, session in sessions:
        files = out[session.name] = {}
        for path in session.iterdir():
            name = logical(path.name)
            if not name or (name in MODE and (not include_mode or session != newest)):
                continue
            try:
                info = checked(path)
            except ValueError:
                continue
            if not stat.S_ISREG(info.st_mode):
                continue
            # No other file can reach this open. Assert scope independently of
            # the earlier enumeration filter, and reject path aliases.
            assert path.parent == session and session.parent == root
            assert NOTIFICATION.fullmatch(name) or (include_mode and session == newest and name in MODE)
            assert path.resolve(strict=True) == path.absolute()
            with path.open('rb') as handle:
                if name in MODE:
                    head = handle.read(2 * 1024 * 1024)
                    tail = b''
                    if info.st_size > len(head):
                        handle.seek(max(len(head), info.st_size - 4 * 1024 * 1024))
                        tail = handle.read(4 * 1024 * 1024)
                    content = head + (b'\n' + tail if tail else b'')
                else:
                    content = handle.read()
            reads.append({'session': session.name, 'logical': name, 'bytes': len(content)})
            files[path.name] = base64.b64encode(content).decode('ascii')
    return {'sessions': out, 'reads': reads}


if __name__ == '__main__':
    try:
        options = json.load(sys.stdin)
        print(json.dumps(sample(options['root'], options.get('includeMode', False))))
    except (OSError, ValueError, AssertionError):
        # Avoid reflecting filename or contents into terminal diagnostics.
        sys.exit('sample read rejected or unavailable')
