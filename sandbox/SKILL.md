---
name: sparky-media
description: Make an image with an image model such as FLUX, using the sparky-media command. Use it when the user asks for a generated picture, illustration, icon, texture or other image file. It only works in terminals started by Sparky.
---

# Make images with sparky-media

```
sparky-media image --out FILE "what the image shows"
```

- `--out` is where the image is saved. It must end with .png, .jpg, .jpeg or .webp. An existing file is only replaced with `--force`.
- `--aspect 16:9` and `--size 1K` are optional. Larger sizes cost more.
- `--model ID` picks another model. `sparky-media models` is free, and lists the allowed models and what this session has spent.

Every image costs the user money, so make one at a time and only as many as they asked for. Tell them the cost that the command prints.

If the command refuses, for example because of the spending limit or a model that isn't allowed, tell the user why. Don't look for another way to make the image. If the command isn't found, this terminal wasn't started by a version of Sparky that has it.

<!-- Written by Sparky. Turning images off in Sparky removes this file. -->
