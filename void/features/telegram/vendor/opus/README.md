# opusscript (libopus as WebAssembly)

Unmodified copy of `opusscript` 0.1.1, the libopus 1.4 bindings ported with Emscripten. Telegram uses it
to decode incoming voice messages for speech recognition and to encode spoken answers as voice messages.
opusscript is under the MIT License (LICENSE); libopus is under the BSD 3-Clause License (build/COPYING.libopus).

Source code: https://github.com/abalabahaha/opusscript and https://opus-codec.org.

Copied with `node tools/vendor-opus.mjs`; VENDOR.json pins the tarball and the hashes of the files.
