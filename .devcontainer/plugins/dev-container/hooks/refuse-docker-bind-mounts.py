#!/usr/bin/env python3
"""Refuse a Bash command that starts a Docker container with a host folder mounted in it.

A PreToolUse hook on Bash (hooks.json). Docker in the dev container is the
host's (docker-outside-of-docker), so a bind mount names a folder of the host machine.
The hook reads the command Claude is about to run and denies it when a docker command
would start a container with any of:

- `-v`/`--volume SRC:DST` whose SRC is a path rather than a volume's name (`/x`, `./x`,
  `~/x`, `$PWD`, `$(pwd)`), on `docker run|create`, `docker container run|create` and
  `docker compose run`;
- `--mount type=bind,...`, or a volume mount with `volume-opt=o=bind`, on those and on
  `docker service create|update`;
- a named volume that already exists as a bind of a host folder, or `--volumes-from` a
  container with a bind mount;
- `docker volume create` with `o=bind`;
- `docker start|restart` of a container that has a bind mount;
- `docker compose up|run|create|start|restart|watch|scale` whose files, rendered by
  `docker compose config` with the command's own files, env files, project directory
  and every profile, give a service a bind mount, a bind-backed volume, or a secret or
  config read from a host file.

It finds `docker` anywhere in a command: after `sudo`, `env` or `timeout`, inside
`bash -c '...'`, `$(...)` and heredocs, across `&&`, `;`, `|` and newlines, following
`cd`. A heredoc's body is read apart from the command around it, its quotes plain
characters as bash reads them, and checked where it stands (it may be a script fed to
`bash`); a line whose quotes do not close (prose with an apostrophe, a comment) is read
with its quotes as plain characters rather than refused.
Not seen: a command that hides the word (a variable, `$(which docker)`), a script or
makefile that runs docker, and Docker's API over its socket. Text that only mentions
such a command (a heredoc, a commit message) is refused too.

Standard library only.
"""

import csv
import json
import os
import re
import shlex
import subprocess
import sys

HOOK = ".claude/hooks/refuse-docker-bind-mounts.py"
NAMED_VOLUME = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]*\Z")
OPERATORS = "();<>|&\n"
DOCKER_VALUE_FLAGS = frozenset((
    "-c", "--context", "-H", "--host", "--config", "-l", "--log-level",
    "--tlscacert", "--tlscert", "--tlskey",
))  # fmt: skip
COMPOSE_VALUE_FLAGS = frozenset((
    "-f", "--file", "-p", "--project-name", "--project-directory", "--env-file",
    "--profile", "--ansi", "--progress", "--parallel",
))  # fmt: skip
COMPOSE_LAUNCHES = frozenset(("up", "run", "create", "start", "restart", "watch", "scale"))
# the short flags of `docker run` and `docker compose run` that take a value
VALUE_SHORTS = frozenset("acehlmpuvw")
TIMEOUT = 30
# a heredoc's opening (`<<EOF`, `<<-'EOF'`, `<< "EOF"`, `<<\EOF`), not a here-string's `<<<`
HEREDOC = re.compile(r"(?<!<)<<(-?)[ \t]*(['\"]?)\\?([A-Za-z_][A-Za-z0-9_]*)\2")
# the line that stands for a heredoc's body in the command around it, with the body's index
BODY = "\0heredoc:"
BODY_LINE = re.compile(re.escape(BODY) + r"(\d+)\Z")


class Refused(Exception):
    pass


def tokens(command, plain=False):
    lexer = shlex.shlex(command, posix=True, punctuation_chars=OPERATORS)
    lexer.whitespace = " \t\r"  # a newline ends a command, as `;` does
    lexer.whitespace_split = True
    lexer.commenters = ""  # never hide text from the check
    if not plain:
        return list(lexer)
    lexer.quotes = ""  # a quote or a backslash is a character of the word it is in
    lexer.escape = ""
    return [token.strip("'\"") for token in lexer]


def lenient_tokens(text):
    """The text's tokens; where its quotes do not close, each line's, a line whose own quotes
    do not close read plain, so `bash -c 'docker run ...` still shows its docker. A backslash
    at a line's end joins the next line to it, as bash does."""
    try:
        return tokens(text)
    except ValueError:
        lines = text.replace("\\\n", " ").split("\n")
        return [token for line in lines for token in line_tokens(line) + ["\n"]]


def line_tokens(line):
    try:
        return tokens(line)
    except ValueError:
        return tokens(line, plain=True)


def is_operator(token):
    # `>`, `2>&1` and the like are redirections, which do not end a command; `''` is a word,
    # an empty one, which does not end the command (`docker run '' -v /x:/y`)
    redirection = bool(set(token) & set("<>"))
    return bool(token) and all(c in OPERATORS for c in token) and not redirection


def expand(word):
    return os.path.expanduser(os.path.expandvars(word))


class CommandLine:
    """A command line read command by command, split at its operators: the folder it is in,
    which each `cd` or `pushd` moves, is its state."""

    def __init__(self, cwd):
        self.cwd = cwd

    def check(self, command, depth=0):
        shell, bodies = self.heredocs(command)
        unread = set(range(len(bodies)))
        segment = []
        for token in lenient_tokens(shell) + [";"]:
            if is_operator(token):
                self.check_segment(segment, depth)
                segment = []
            elif not segment and (body := BODY_LINE.match(token)):
                # a body, checked where it stands, from the folder the command is in; a `cd`
                # in it is its script's own
                index = int(body[1])
                unread.discard(index)
                CommandLine(self.cwd).check(bodies[index], depth)
            else:
                segment.append(token)
        # a body whose line a quote took in (`<<` in a string)
        for index in sorted(unread):
            CommandLine(self.cwd).check(bodies[index], depth)

    def heredocs(self, command):
        """The command with each heredoc's body taken out, and the bodies: bash reads no
        quote in a body, so an apostrophe in its prose opens none in the command around it.
        A line of its own, BODY and the body's index, stands after the line opening the body.
        """
        shell, bodies = [], []
        lines = iter(command.split("\n"))
        for line in lines:
            shell.append(line)
            for dash, _, word in HEREDOC.findall(line):
                body = []
                for inner in lines:
                    if (inner.lstrip("\t") if dash else inner) == word:
                        break
                    body.append(inner)
                shell.append(f"{BODY}{len(bodies)}")
                bodies.append("\n".join(body))
        return "\n".join(shell), tuple(bodies)

    def check_segment(self, segment, depth):
        if not segment:
            return
        if segment[0] in ("cd", "pushd"):
            target = segment[1] if len(segment) > 1 else "~"
            if target != "-":
                self.cwd = os.path.normpath(os.path.join(self.cwd, expand(target)))
            return
        for token in segment:  # `bash -c '...'`, a quoted `$(...)`, from the folder it is in
            if depth < 4 and "docker" in token and re.search(r"\s", token):
                CommandLine(self.cwd).check(token, depth + 1)
        for i, token in enumerate(segment):
            name = os.path.basename(token)
            if name == "docker":
                docker(segment[i + 1 :], self.cwd)
                break
            if name == "docker-compose":
                compose(segment[i + 1 :], self.cwd)
                break


def leading_options(args, value_flags):
    """How many of args are options before the first word: each flag, and the value after
    one of value_flags."""
    if not args or not args[0].startswith("-"):
        return 0
    step = 2 if args[0] in value_flags else 1
    return step + leading_options(args[step:], value_flags)


def docker(args, cwd):
    i = leading_options(args, DOCKER_VALUE_FLAGS)
    if i >= len(args):
        return
    word, after = args[i], args[i + 1 :]
    grouped = word in ("container", "service", "volume") and bool(after)
    command = (f"{word} {after[0]}" if grouped else word).removeprefix("container ")
    rest = after[1:] if grouped else after
    if command in ("run", "create", "service create", "service update"):
        launch(rest)
    elif command in ("start", "restart"):
        for name in rest:
            if not name.startswith("-"):
                container_binds(name)
    elif command == "volume create":
        volume_create(rest)
    elif command == "compose":
        compose(rest, cwd)


def launch(args):
    for i, arg in enumerate(args):
        following = args[i + 1] if i + 1 < len(args) else ""
        if arg.startswith("--"):
            flag, eq, written = arg.partition("=")
            value = written if eq else following
            if flag == "--volume":
                volume_flag(flag, value)
            elif flag in ("--mount", "--mount-add"):
                mount_flag(flag, value)
            elif flag == "--volumes-from":
                container_binds(value.split(":")[0])
        elif arg.startswith("-"):
            for j, short in enumerate(arg[1:], 2):  # `-itv /x:/y`, `-v/x:/y`
                if short in VALUE_SHORTS:
                    if short == "v":
                        attached = arg[j:].removeprefix("=")
                        volume_flag("-v", attached or following)
                    break


def volume_flag(flag, spec):
    parts = spec.split(":")
    if len(parts) < 2 or not parts[0]:
        return  # an anonymous volume
    if not NAMED_VOLUME.match(parts[0]):
        raise Refused(f"`{flag} {spec}` mounts the host path {parts[0]}")
    volume_binds(parts[0])


def mount_flag(flag, spec):
    fields = tuple(
        (key.strip().lower(), value)
        for key, _, value in (field.partition("=") for field in next(csv.reader([spec]), []))
    )
    volume_options = tuple(value for key, value in fields if key == "volume-opt")
    options = {key: value.strip() for key, value in fields if key != "volume-opt"}
    kind = options.get("type", "volume").lower()
    if kind == "bind":
        raise Refused(f"`{flag} {spec}` is a bind mount of a host path")
    if kind == "volume":
        if any(binds(option) for option in volume_options):
            raise Refused(f"`{flag} {spec}` is a volume bound to a host path")
        source = options.get("source") or options.get("src")
        if source:
            volume_binds(source)


def binds(option):
    key, _, value = option.partition("=")
    return key.strip() == "o" and bool(
        {"bind", "rbind"} & {v.strip() for v in value.split(",")}
    )


def volume_create(args):
    for i, arg in enumerate(args):
        following = args[i + 1] if i + 1 < len(args) else ""
        for flag in ("--opt", "-o"):
            if arg == flag:
                value = following
            elif arg.startswith(flag):
                value = arg[len(flag) :].removeprefix("=")
            else:
                continue
            if binds(value):
                raise Refused(f"`docker volume create {flag} {value}` binds a host path")
            break


def inspect(*command):
    try:
        done = subprocess.run(
            ["docker", *command], capture_output=True, text=True, timeout=TIMEOUT
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    if done.returncode != 0:
        return None  # none by that name yet: the command makes a plain one or fails
    try:
        return json.loads(done.stdout)
    except ValueError:
        return None


def volume_binds(name):
    options = inspect("volume", "inspect", "--format", "{{json .Options}}", name)
    if options and binds(f"o={options.get('o', '')}"):
        raise Refused(f"the volume {name} is a bind of the host path {options.get('device')}")


def container_binds(name):
    mounts = inspect(
        "inspect", "--type", "container", "--format", "{{json .Mounts}}", name
    )
    for mount in mounts or []:
        if mount.get("Type") == "bind":
            raise Refused(
                f"the container {name} has the host path {mount.get('Source')} mounted"
            )
        if mount.get("Type") == "volume" and mount.get("Name"):
            volume_binds(mount["Name"])


def compose(args, cwd):
    i = leading_options(args, COMPOSE_VALUE_FLAGS)
    options = args[:i]
    if i >= len(args) or args[i] not in COMPOSE_LAUNCHES:
        return
    if args[i] == "run":
        launch(args[i + 1 :])
    command = ["docker", "compose", *map(expand, options), "--profile", "*"]
    try:
        done = subprocess.run(
            [*command, "config", "--format", "json"],
            capture_output=True,
            text=True,
            cwd=cwd if os.path.isdir(cwd) else None,
            timeout=TIMEOUT,
        )
    except (OSError, subprocess.TimeoutExpired) as error:
        raise Refused(f"`docker compose config` could not be run to check the mounts: {error}")
    if done.returncode != 0:
        reason = " ".join(done.stderr.split())[-300:]
        raise Refused(f"`docker compose config` failed, so the mounts were not checked: {reason}")
    config = json.loads(done.stdout)
    for name, service in (config.get("services") or {}).items():
        for volume in service.get("volumes") or []:
            if volume.get("type") == "bind":
                raise Refused(
                    f"the compose service {name} mounts the host path {volume.get('source')}"
                )
        for source in service.get("volumes_from") or []:
            if source.startswith("container:"):
                container_binds(source.split(":")[1])
    for key, volume in (config.get("volumes") or {}).items():
        if binds(f"o={(volume.get('driver_opts') or {}).get('o', '')}"):
            raise Refused(f"the compose volume {key} is a bind of a host path")
        volume_binds(volume.get("name") or key)
    for section in ("secrets", "configs"):
        for key, entry in (config.get(section) or {}).items():
            if entry.get("file"):
                raise Refused(
                    f"the compose {section[:-1]} {key} mounts the host file {entry['file']}"
                )


def deny(detail):
    reason = (
        f"Refused: {detail}. A bind mount names a folder of the host machine (Docker "
        "here is the host's, docker-outside-of-docker), and this project refuses them "
        f"({HOOK}). Use a named volume, `docker cp`, or copy the files in at build; if "
        "the mount is needed, ask the user to run the command themselves (`! <command>`). "
        "If this was text rather than a command to run, write it with the Write tool."
    )
    output = {
        "hookSpecificOutput": {
            "hookEventName": "PreToolUse",
            "permissionDecision": "deny",
            "permissionDecisionReason": reason,
        }
    }
    print(json.dumps(output))


def main():
    data = json.load(sys.stdin)
    command = (data.get("tool_input") or {}).get("command") or ""
    if data.get("tool_name") != "Bash" or "docker" not in command:
        return
    try:
        if re.search(r"\b(type|o)=r?bind\b", command):
            raise Refused("the command names a bind mount (`type=bind` or `o=bind`)")
        CommandLine(data.get("cwd") or os.getcwd()).check(command)
    except Refused as refused:
        deny(str(refused))
    except Exception as error:  # fail closed on a command naming docker
        deny(f"the command could not be checked ({type(error).__name__}: {error})")


if __name__ == "__main__":
    main()
