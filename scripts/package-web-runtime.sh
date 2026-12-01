#!/bin/sh
set -eu

root=$2
binary="$root/usr/local/bin/wartaq-web"
install -D "$1" "$binary"
strip "$binary"

libraries=$(ldd "$binary")
if printf '%s\n' "$libraries" | grep -q 'not found'; then
    printf '%s\n' "$libraries" >&2
    exit 1
fi
# Copy the linked libraries and ELF loader at their original paths.
printf '%s\n' "$libraries" |
    awk '/=> \// { print $3 } $1 ~ /^\// { print $1 }' |
    xargs -r cp --dereference --parents --target-directory "$root"

mkdir -p "$root/var/lib/dpkg/status.d"
for package in libc6 libgcc-s1; do
    dpkg-query -s "$package" > "$root/var/lib/dpkg/status.d/$package"
    cp --dereference --parents "/usr/share/doc/$package/copyright" "$root"
done
