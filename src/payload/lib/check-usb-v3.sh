#!/bin/bash
# Pinned by the administrator-approved DSM task. Only the offline check runs as root.
export PATH=/usr/sbin:/usr/bin:/sbin:/bin:/usr/syno/sbin:/usr/syno/bin
export LC_ALL=C
umask 077
job=$1
key=$2
[[ $EUID == 0 && "$job" =~ ^[a-z0-9]{32}$ && "$key" =~ ^[a-z0-9]{32}$ ]] || exit 1
if (( $# == 2 )); then
    requested_mount=
    worker_args="checked $job v3"
elif (( $# == 4 )) && [[ "$3" =~ ^[0-9]+:[0-9]+:[0-9]+$ && "$4" =~ ^[a-z0-9]{32}$ ]]; then
    requested_mount=$3
    worker_args="repair $job $requested_mount $4"
else
    exit 1
fi
cd / || exit 1

fail() { printf '%s\n' "$*"; exit 1; }

skip_check() {
    printf 'WARNING — USB check and repair skipped. %s Drive left mounted.\n' "$*"
    exit 69
}

available() {
    local path
    path=$(command -v "$1") && [[ -f "$path" && -x "$path" ]]
}

run_checker() {
    local rc
    check_namespaces && offline || fail 'Device changed or is still mounted. Stopping the offline check.'
    printf 'Running %s %s on %s (%s)\n' "$tool" "$*" "$node" "$fs"
    "$tool" "$@" "$node" </dev/null
    rc=$?
    printf '\n%s exited with code %s.\n' "$tool" "$rc"
    return "$rc"
}

repair_exfat() {
    local flag repair verify
    # exfatprogs uses 1 for corrected errors and 4 for remaining errors.
    # Some older checkers report 1 even on a failed read-only check.
    for flag in -a -y; do
        if [[ "$flag" == -y ]]; then
            echo 'exFAT errors remain. Retrying once with automatic confirmation (-y). Damaged files may be truncated or removed.'
        fi
        run_checker "$flag"
        repair=$?
        case "$repair" in
            0|1|4|5) ;;
            *) fail "$tool $flag failed (exit $repair). Stopping repair." ;;
        esac

        # A repair exit code alone is insufficient to allow a writable mount.
        run_checker -n
        verify=$?
        case "$verify" in
            0)
                echo "USB exfat check completed ($tool $flag, exit $repair). Read-only verification passed."
                return 0 ;;
            1|4|5) ;;
            *) fail "$tool -n failed (exit $verify). Could not verify the repair." ;;
        esac
    done
    fail "Unresolved exfat errors after automatic repair ($tool -n, exit $verify)."
}

same_device() {
    [[ -b "$node" && "$node" -ef /proc/self/fd/8 &&
       "$(readlink -f "/sys/dev/block/$device")" == "$sys" &&
       "$(stat -Lc '%t:%T' "$node")" == "$hex" ]]
}

check_namespaces() {
    # A container can keep a bind mount alive even after DSM unmounts its share.
    local ns info identity number
    local -A seen=()
    for ns in /proc/[0-9]*/ns/mnt; do
        [[ -e "$ns" && ! "$ns" -ef /proc/self/ns/mnt ]] || continue
        identity=$(readlink "$ns") || continue
        [[ -z "${seen[$identity]}" ]] || continue
        info=${ns%/ns/mnt}/mountinfo
        while read -r _ _ number _; do
            [[ "$number" != "$device" ]] || return 1
        done < "$info" || { [[ ! -e "$ns" ]] && continue; return 1; }
        seen[$identity]=1
    done
    return 0
}

offline() {
    local number path
    same_device && [[ -d "$target" && ! -L "$target" && ! -L "${target%/*}" ]] || return 1
    local has_mounts=0
    while read -r _ _ number _ path _; do
        has_mounts=1
        [[ "$number" != "$device" && "$path" != "$target" ]] || return 1
    done < /proc/self/mountinfo || return 1
    [[ $has_mounts == 1 ]]
}

restore() {
    local result=$? mode=rw option
    local -a original
    trap - EXIT
    # Keep DSM's mount options, with exactly one access mode. A manual
    # repair may have started on a partition protected by a previous check.
    IFS=, read -ra original <<< "$options"
    options=
    for option in "${original[@]}"; do
        [[ "$option" == ro || "$option" == rw ]] || options+=",$option"
    done
    if (( result != 0 )); then mode=ro; fi
    if ! offline || ! mount -t "$fs" -o "$mode$options" "$node" "$target" >&2; then
        fail 'Could not safely remount the USB partition. Check External Devices in DSM.'
    fi
    if (( result != 0 )); then echo 'The partition was remounted read-only.'; fi
    exit "$result"
}

check_partition() (
    # Resolve the mount in the trusted namespace. Never accept device paths or
    # mount options from the package account or the contents of a USB drive.
    local id number root path rest target device fs node sys hex options tool code source type opts
    local -a flags
    while read -r id _ number root path rest; do
        [[ "$id" == "$1" ]] || continue
        [[ "$root" == / && "$path" =~ ^/volumeUSB[0-9]+/usbshare[0-9]*(-[0-9]+)?$ &&
           "$number" =~ ^[0-9]+:[0-9]+$ ]] || fail 'Not a DSM USB partition.'
        target=$path device=$number
        read -r fs node _ <<< "${rest#* - }"
        break
    done < /proc/self/mountinfo
    [[ -z "$requested_mount" || "$requested_mount" == "$1:$device" ]] ||
        fail 'The confirmed USB partition changed. Repair cancelled.'
    [[ -n "$target" && ! -L "$target" && ! -L "${target%/*}" &&
       -f "$target/.drvky-mirror-$key" && ! -L "$target/.drvky-mirror-$key" ]] ||
        fail 'USB mount or authorized key file changed.'
    case "$fs" in
        ext2|ext3|ext4) tool=e2fsck; flags=(-f -p); available "$tool" || tool="fsck.$fs" ;;
        exfat)
            tool=fsck.exfat
            if ! available "$tool" && available exfatfsck; then tool=exfatfsck; fi ;;
        vfat) tool=fsck.fat; flags=(-a); available "$tool" || tool=fsck.vfat ;;
        *) skip_check "No supported repair tool for $fs." ;;
    esac
    for command in "$tool" mount umount; do
        available "$command" || skip_check "The required tool $command is unavailable for $fs."
    done
    sys=$(readlink -f "/sys/dev/block/$device") || fail 'Cannot identify USB device.'
    [[ "$node" =~ ^/dev/[a-zA-Z0-9_-]+$ && -b "$node" && "$sys" =~ /usb[0-9]+/.*/block/ ]] ||
        fail 'Could not verify a physical USB block device.'
    printf -v hex '%x:%x' "${device%:*}" "${device#*:}"
    exec 8<"$node" || fail 'Cannot open USB device.'
    same_device || fail 'USB device changed.'
    while read -r source path type opts _; do
        if [[ "$source" == "$node" && "$path" == "$target" && "$type" == "$fs" ]]; then
            options=$opts
        fi
    done < /proc/self/mounts
    [[ ",$options," == *,rw,* || ( -n "$requested_mount" && ",$options," == *,ro,* ) ]] ||
        fail 'Cannot restore original mount options.'
    local found=0
    while read -r id _ number _ path _; do
        if [[ "$id" == "$1" && "$path" == "$target" && "$number" == "$device" ]]; then
            found=1
        elif [[ "$number" == "$device" || "$path" == "$target" || "$path" == "$target/"* ]]; then
            fail 'USB partition has additional mounts. Check skipped.'
        fi
    done < /proc/self/mountinfo
    check_namespaces || fail 'Cannot exclude another active mount. Check skipped.'
    if [[ $found != 1 ]] || ! same_device; then fail 'USB mount changed.'; fi

    # No forced or lazy unmount. An active user of the drive prevents repair.
    trap '' HUP INT TERM
    umount "$target" >&2 || fail 'USB partition is busy or could not be unmounted. Check skipped.'
    trap restore EXIT
    if [[ "$fs" == exfat ]]; then
        repair_exfat
        exit 0
    fi
    run_checker "${flags[@]}"
    code=$?
    if (( code == 1 )) && [[ "$tool" != e2fsck ]]; then
        if ! run_checker -n; then fail "Unresolved $fs errors."; fi
    elif (( code > 1 )); then
        fail "$tool failed (exit $code)."
    fi
    echo "USB $fs check completed ($tool, exit $code)."
)

# Accept one check request from the package worker after it releases the
# mount. Only a separate, mount-bound manual task can start on read-only USB.
coproc MIRROR {
    exec su -s /bin/bash -c "exec /var/packages/synosimpleusbmirror/target/bin/run-backup $worker_args" synosimpleusbmirror
}
pid=$MIRROR_PID
exec 3<&"${MIRROR[0]}" 4>&"${MIRROR[1]}" || exit 1
if read -r mount_id requested_key <&3; then
    if [[ "$mount_id" =~ ^[0-9]+$ && "$requested_key" == "$key" ]]; then
        # Frame each line so a diagnostic can never be parsed as the result.
        # Keep draining the checker even if the worker disconnects during repair.
        check_partition "$mount_id" 2>&1 | (
            trap '' PIPE
            while IFS= read -r line || [[ -n "$line" ]]; do
                printf 'LOG %s\n' "$line" || { cat >/dev/null; break; }
            done
        ) >&4
        printf 'DONE %s\n' "${PIPESTATUS[0]}" >&4
    else
        printf 'LOG DSM check authorization does not match this job. Save it again.\nDONE 1\n' >&4
    fi
fi
wait "$pid"
