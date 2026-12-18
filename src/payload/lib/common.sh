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
            USB_MOUNT_ID=$mount_id
            USB_DEVICE=$device
            USB_MOUNT_OPTIONS=${remainder%% *}
            read -r _ USB_SOURCE _ <<< "${remainder#* - }"
            return 0
        fi
    done < /proc/self/mountinfo
    return 1
}

find_drive() {
    local share marker
    DRIVE='' DRIVE_CONFLICT=false
    for share in /volumeUSB*/usbshare*; do
        usb_valid "$share" || continue
        marker="$share/.drvky-mirror-$KEY"
        [[ -f "$marker" && ! -L "$marker" ]] || continue
        if [[ -n "$DRIVE" ]]; then
            DRIVE_CONFLICT=true
            echo 'Multiple USB drives have this key file. Connect only one matching drive at a time.' >&2
            return 1
        fi
        DRIVE="$share"
        DRIVE_MOUNT_ID=$USB_MOUNT_ID
        DRIVE_OPTIONS=$USB_MOUNT_OPTIONS
        DRIVE_DEVICE=$USB_DEVICE
        DRIVE_SOURCE=$USB_SOURCE
    done
    [[ -n "$DRIVE" ]] || { printf '%s\n' 'No USB drive with this key file was found.' >&2; return 1; }
}

take_drive() {
    local device=$1
    [[ "$device" =~ ^[0-9]+:[0-9]+$ ]] || return 1
    # Use the mount's device number, without touching the drive while waiting.
    exec 8>>"$STATE/locks/usb-$device.lock" && flock "${2:--x}" 8
}

read_usb_space() {
    local stats used free mounted total tenths threshold=$3
    # POSIX df reports KiB. Ignore its rounded Use% and any blocks reserved for root.
    stats=$(df -Pk "$1" 2>/dev/null) || return 1
    read -r _ _ used free _ mounted <<< "${stats##*$'\n'}"
    [[ "$mounted" == "$1" && "$used" =~ ^[0-9]+$ && "$free" =~ ^-?[0-9]+$ ]] || return 1
    usb_valid "$1" && [[ "$USB_MOUNT_ID" == "$2" ]] || return 1
    if (( free < 0 )); then free=0; fi
    total=$((used + free))
    (( total > 0 )) || return 1
    USB_FREE_BYTES=$((free * 1024))
    USB_OVER_LIMIT=false
    if (( used * 100 > total * threshold )); then USB_OVER_LIMIT=true; fi
    tenths=$(((used * 1000 + total / 2) / total))
    printf -v USB_USAGE '%d.%d%%' "$((tenths / 10))" "$((tenths % 10))"
    if [[ "$USB_OVER_LIMIT" == true ]] && (( tenths == threshold * 10 )); then
        USB_USAGE=">$threshold%"
    fi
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

flush_usb() {
    local result=0
    # syncfs can report write errors that a global sync alone cannot report.
    if [[ "$(sync --help 2>&1)" == *"-f"* ]]; then sync -f . || result=1; fi
    sync || result=1
    return "$result"
}

write_usb_finish() {
    local key="$1" stamp temporary marker=".finish-mirror-$1.txt"
    [[ "$key" =~ ^[a-z0-9]{32}$ ]] || return 1
    [[ ! -L "$marker" && ( ! -e "$marker" || -f "$marker" ) ]] || return 1
    stamp=$(date '+%Y-%m-%d-%H-%M-%S') || return 1
    temporary=$(mktemp "./$marker.XXXXXX") || return 1
    if printf '%s\n' "$stamp" > "$temporary" && mv -fT -- "$temporary" "$marker"; then
        flush_usb
        return $?
    fi
    rm -f -- "$temporary"
    return 1
}

read_usb_finish() {
    local marker="$1/.finish-mirror-$2.txt" stamp
    [[ -f "$marker" && ! -L "$marker" ]] || return 1
    IFS= read -r -n 21 stamp 2>/dev/null < "$marker" || :
    stamp=${stamp%$'\r'}
    [[ "$stamp" =~ ^([0-9]{4}-[0-9]{2}-[0-9]{2})-([0-9]{2})-([0-9]{2})-([0-9]{2})$ ]] || return 1
    TZ=UTC0 date -d "${BASH_REMATCH[1]} ${BASH_REMATCH[2]}:${BASH_REMATCH[3]}:${BASH_REMATCH[4]}" \
        '+%Y-%m-%d %H:%M:%S' 2>/dev/null
}

parse_job() {
    IFS= read -r NAME && IFS= read -r KEY && mapfile -t SOURCES || return 1
    # The second field in RC3–RC8 identifies jobs that may need a DSM task
    # update. It has no effect on a run and is always zero in new job settings.
    DELETE_FIRST=0 SPACE_THRESHOLD=90 LEGACY_SCHEDULE=0
    if [[ "${SOURCES[0]}" == options=* ]]; then
        [[ "${SOURCES[0]}" =~ ^options=([01]),([01])(,([1-9][0-9]?|100))?$ ]] || return 1
        DELETE_FIRST=${BASH_REMATCH[1]}
        LEGACY_SCHEDULE=${BASH_REMATCH[2]}
        SPACE_THRESHOLD=${BASH_REMATCH[4]:-$SPACE_THRESHOLD}
        SOURCES=("${SOURCES[@]:1}")
    fi
    [[ "$KEY" =~ ^[a-z0-9]{32}$ && ${#SOURCES[@]} -gt 0 ]]
}

load_job() {
    [[ -f "$JOB/config" ]] && parse_job < "$JOB/config"
}

job_text() {
    printf '%s\n' "$NAME" "$KEY" "options=$DELETE_FIRST,0,$SPACE_THRESHOLD" "${SOURCES[@]}"
}

load_status() {
    local first_line start_pattern='^\[([0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2})\] '
    local -a lines
    RUN_STATUS=never RUN_UPDATED='' LAST_STARTED='' LAST_SUCCESS='' RUN_WARNING='' RUN_WARNING_THRESHOLD=''
    mapfile -tn 6 lines 2>/dev/null < "$JOB/status" || return 0
    RUN_STATUS=${lines[0]:-never}
    RUN_UPDATED=${lines[1]:-}
    LAST_STARTED=${lines[2]:-}
    LAST_SUCCESS=${lines[3]:-}
    # Preserve earlier copy timestamps. Some old status records describe
    # a separate maintenance run, with no information on the backup result.
    case "$RUN_STATUS" in
        checking) RUN_STATUS=interrupted ;;
        warning)
            case "${lines[4]:-}" in
                space|both) RUN_WARNING=space ;;
                *) RUN_STATUS=success ;;
            esac ;;
        never|waiting|running|cancelling|finalizing|cancelled|interrupted|success|error) ;;
        *) RUN_STATUS=never ;;
    esac
    # Preserve the threshold at completion even if the job is edited later.
    # RC5 used a fixed 90% and did not store it in the status file.
    if [[ "$RUN_WARNING" == space ]]; then
        RUN_WARNING_THRESHOLD=${lines[5]:-90}
        [[ "$RUN_WARNING_THRESHOLD" =~ ^([1-9][0-9]?|100)$ ]] || RUN_WARNING_THRESHOLD=90
    fi
    if (( ${#lines[@]} == 2 )); then
        # Older versions recorded the latest phase and logged the start internally.
        if [[ "$RUN_STATUS" == success ]]; then LAST_SUCCESS=$RUN_UPDATED; fi
        if IFS= read -r first_line 2>/dev/null < "$JOB/last.log" &&
            [[ "$first_line" =~ $start_pattern ]]; then
            LAST_STARTED=${BASH_REMATCH[1]}
        fi
    fi
}

write_status() {
    local temporary now RUN_STATUS RUN_UPDATED LAST_STARTED LAST_SUCCESS RUN_WARNING RUN_WARNING_THRESHOLD
    load_status
    now=$(date '+%Y-%m-%d %H:%M:%S') || return 1
    if [[ "${2:-}" == start ]]; then LAST_STARTED=$now; fi
    if [[ "$1" == success || "$1" == warning ]]; then LAST_SUCCESS=$now; fi
    RUN_WARNING='' RUN_WARNING_THRESHOLD=''
    if [[ "$1" == warning ]]; then RUN_WARNING=$2; fi
    if [[ "$RUN_WARNING" == space ]]; then RUN_WARNING_THRESHOLD=$SPACE_THRESHOLD; fi
    temporary=$(mktemp "$JOB/status.XXXXXX") || return 1
    if printf '%s\n' "$1" "$now" "$LAST_STARTED" "$LAST_SUCCESS" "$RUN_WARNING" "$RUN_WARNING_THRESHOLD" > "$temporary" &&
       mv -f -- "$temporary" "$JOB/status"; then
        return 0
    fi
    rm -f -- "$temporary"
    return 1
}

begin_run() {
    rm -f -- "$JOB/worker" && : > "$JOB/last.log" && write_status waiting start
}
