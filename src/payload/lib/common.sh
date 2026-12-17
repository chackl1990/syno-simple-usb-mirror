#!/bin/bash
export PATH=/usr/bin:/bin:/usr/sbin:/sbin:/usr/syno/bin:/usr/syno/sbin
export LC_ALL=C
umask 077
ROOT=/var/packages/synosimpleusbmirror
TARGET="$ROOT/target"
STATE="$ROOT/var/mirror"
ENABLED="$STATE/enabled"
APP_ID=SYNO.SDS.SynoSimpleUSBMirror.Instance

take_lifecycle() {
    exec 7>>"$STATE/lifecycle.lock" && flock -n "${1:--x}" 7
}

open_job() {
    [[ "$1" =~ ^[a-z0-9]{32}$ ]] || return 1
    JOB="$STATE/jobs/$1"
}

take_job() {
    exec 9>>"$JOB/run.lock" && flock -n 9
}

take_control() {
    exec 6>>"$JOB/control.lock" && flock -x 6
}

proc_identity() {
    local row
    local -a fields
    [[ "$1" =~ ^[1-9][0-9]*$ ]] || return 1
    IFS= read -r row < "/proc/$1/stat" || return 1
    read -r -a fields <<< "${row##*) }"
    [[ ${fields[2]:-} =~ ^[1-9][0-9]*$ && ${fields[19]:-} =~ ^[0-9]+$ ]] || return 1
    PROC_GROUP=${fields[2]}
    PROC_START=${fields[19]}
}

record_worker() {
    local temporary
    proc_identity "$$" && [[ "$PROC_GROUP" == "$$" ]] || return 1
    temporary=$(mktemp "$JOB/worker.XXXXXX") || return 1
    if printf '%s %s\n' "$$" "$PROC_START" > "$temporary" && mv -f -- "$temporary" "$JOB/worker"; then
        return 0
    fi
    rm -f -- "$temporary"
    return 1
}

active() (
    [[ -f "$JOB/run.lock" ]] || return 1
    exec 9<"$JOB/run.lock" && ! flock -n 9
)

random_key() {
    local byte key= alphabet=abcdefghijklmnopqrstuvwxyz0123456789
    local bytes
    while (( ${#key} < 32 )); do
        bytes=$(od -An -v -tu1 -N128 /dev/urandom) || return 1
        [[ -n "$bytes" ]] || return 1
        for byte in $bytes; do
            (( byte < 252 )) || continue
            key+=${alphabet:byte%36:1}
            (( ${#key} == 32 )) && break
        done
    done
    printf '%s\n' "$key"
}

source_visible() {
    local source="$1" folder=${1##*/}
    [[ "$source" =~ ^/volume[0-9]+/[^/]+$ &&
       "$folder" != .* && "$folder" != @* && ! "$source" =~ [[:cntrl:]] &&
       -d "$source" ]]
}

source_valid() {
    source_visible "$1" && [[ ! -L "$1" && -r "$1" && -x "$1" ]]
}

usb_valid() {
    local mount_id parent_id device mount_root mount_path remainder
    [[ "$1" =~ ^/volumeUSB[0-9]+/usbshare[0-9]*(-[0-9]+)?$ &&
       -d "$1" && ! -L "$1" ]] || return 1

    # Field 5 is the mount point. DSM USB paths here have no escaped characters.
    while IFS=' ' read -r mount_id parent_id device mount_root mount_path remainder; do
        if [[ "$mount_path" == "$1" ]]; then
            return 0
        fi
    done < /proc/self/mountinfo
    return 1
}

find_drive() {
    local share marker
    DRIVE=
    for share in /volumeUSB*/usbshare*; do
        usb_valid "$share" || continue
        marker="$share/.drvky-mirror-$KEY"
        [[ -f "$marker" && ! -L "$marker" ]] || continue
        [[ -z "$DRIVE" ]] || { printf '%s\n' 'Multiple USB drives have this key file.' >&2; return 1; }
        DRIVE="$share"
    done
    [[ -n "$DRIVE" ]] || { printf '%s\n' 'No USB drive with this key file was found.' >&2; return 1; }
}

take_drive() {
    local device
    device=$(stat -Lc '%d' .) || return 1
    [[ "$device" =~ ^[0-9]+$ ]] || return 1
    exec 8>>"$STATE/locks/usb-$device.lock" && flock "${1:--x}" 8
}

open_usb_log() {
    local stamp="$1" key="$2" log_dir=".mirror-log-$2"
    [[ "$stamp" =~ ^[0-9]{4}(-[0-9]{2}){5}$ ]] || return 1
    [[ "$key" =~ ^[a-z0-9]{32}$ ]] || return 1
    [[ ! -L "$log_dir" ]] && mkdir -p -- "$log_dir" || return 1
    USB_LOG_PATH="$log_dir/$stamp.log"
    # Keep previous logs intact and reject symlinks.
    set -o noclobber
    if ! exec 5>"$USB_LOG_PATH"; then
        set +o noclobber
        return 1
    fi
    set +o noclobber
}

write_usb_finish() {
    local key="$1" stamp temporary marker=".finish-mirror-$1.txt"
    [[ "$key" =~ ^[a-z0-9]{32}$ ]] || return 1
    [[ ! -L "$marker" && ( ! -e "$marker" || -f "$marker" ) ]] || return 1
    stamp=$(date '+%Y-%m-%d-%H-%M-%S') || return 1
    temporary=$(mktemp "./$marker.XXXXXX") || return 1
    if printf '%s\n' "$stamp" > "$temporary" && mv -fT -- "$temporary" "$marker"; then
        sync
        return $?
    fi
    rm -f -- "$temporary"
    return 1
}

load_job() {
    [[ -f "$JOB/config" ]] || return 1
    {
        IFS= read -r NAME && IFS= read -r KEY && mapfile -t SOURCES
    } < "$JOB/config" || return 1
    [[ "$KEY" =~ ^[a-z0-9]{32}$ && ${#SOURCES[@]} -gt 0 ]]
}

write_status() {
    local temporary
    temporary=$(mktemp "$JOB/status.XXXXXX") || return 1
    if printf '%s\n%s\n' "$1" "$(date '+%Y-%m-%d %H:%M:%S')" > "$temporary" &&
       mv -f -- "$temporary" "$JOB/status"; then
        return 0
    fi
    rm -f -- "$temporary"
    return 1
}
