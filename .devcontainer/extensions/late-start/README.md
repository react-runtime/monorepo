# Late Start

Starts the extensions VS Code gave up on while the window was hidden.

An extension can ask to start when the workspace contains a file (`workspaceContains:…`). VS Code
searches for it once, for 7 seconds. A hidden window answers about once a minute, so in a container
rebuilt while you look at something else the search times out ("Not activating extension …: Timed
out while searching"), and the extension stays off until a reload.

As soon as the window has the focus (and VS Code has had 10 seconds after a start or an install to do
it itself), this extension repeats the search for each extension that is not
running and starts those with a match. Each is searched for once per window. The Late Start output
channel says what it started.
