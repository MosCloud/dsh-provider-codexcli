#!/bin/sh
# Reviewer helper (rev-glm, 0.3.0 review): fetch the npm tarballs of two DSH package versions
# into /tmp/dsh-diff/{old,new}/<pkg> for a source diff. Nothing is installed into DSH or a profile.
set -u
OLD="${OLD:-0.2.2-rc.5}"
NEW="${NEW:-0.3.0-rc.1}"
ROOT="${ROOT:-/tmp/dsh-diff}"
for pkg in "$@"; do
  for side in old new; do
    ver="$OLD"; [ "$side" = new ] && ver="$NEW"
    dir="$ROOT/$side/$pkg"; rm -rf "$dir"; mkdir -p "$dir"
    tgz=$(cd "$dir" && npm pack "@deepseek-ai/$pkg@$ver" --silent 2>/dev/null | tail -1)
    if [ -n "$tgz" ] && [ -f "$dir/$tgz" ]; then tar -xzf "$dir/$tgz" -C "$dir" && rm -f "$dir/$tgz"; mv "$dir/package" "$dir/src-root" 2>/dev/null
      echo "ok   $side $pkg $ver"; else echo "MISS $side $pkg $ver"; rm -rf "$dir"; fi
  done
done
