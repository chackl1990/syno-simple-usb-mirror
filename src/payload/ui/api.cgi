#!/bin/bash

headers() {
    printf 'Status: %s\r\nContent-Type: %s; charset=utf-8\r\n' "$1" "$2"
    printf 'Cache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\n\r\n'
}

respond() {
    headers "$1" 'text/plain'
    printf '%s\n' "$2"
    exit 0
}

# Authenticate every request through the active DSM session.
# The custom header restricts browser requests to the same origin.
if [[ "${HTTP_X_USB_MIRROR_REQUEST:-}" != 1 ||
      ( -n "${HTTP_SEC_FETCH_SITE:-}" && "$HTTP_SEC_FETCH_SITE" != same-origin ) ]]; then
    respond '403 Forbidden' 'Open SynoSimpleUSBMirror from DSM.'
fi
AUTHENTICATE='/usr/syno/synoman/webman/modules/authenticate.cgi'
SESSION_TOKEN="${HTTP_X_SYNO_TOKEN:-}"
if [[ -n "$SESSION_TOKEN" && ! "$SESSION_TOKEN" =~ ^[a-zA-Z0-9._~+/-]+=*$ ]]; then
    respond '401 Unauthorized' 'Invalid DSM session token.'
fi
AUTH_QUERY=
if [[ -n "$SESSION_TOKEN" ]]; then
    encoded=${SESSION_TOKEN//+/%2B}
    encoded=${encoded//\//%2F}
    encoded=${encoded//=/%3D}
    AUTH_QUERY="SynoToken=$encoded"
fi
# Forward the original cookies and client IP to the DSM login checker.
# Keep the token in the header and the local check process environment.
DSM_USER=$(REQUEST_METHOD=GET CONTENT_LENGTH=0 QUERY_STRING="$AUTH_QUERY" \
    REQUEST_URI="/webman/3rdparty/synosimpleusbmirror/api.cgi?${AUTH_QUERY}" \
    "$AUTHENTICATE" </dev/null 2>/dev/null) ||
    respond '401 Unauthorized' 'Could not verify the DSM session. Reopen the app from the DSM main menu.'
unset HTTP_COOKIE HTTP_X_SYNO_TOKEN SESSION_TOKEN AUTH_QUERY encoded
if [[ -z "$DSM_USER" || "$DSM_USER" == *$'\n'* ]]; then
    respond '401 Unauthorized' 'Sign in to DSM and reopen the app.'
fi
GROUPS_LIST=$(/usr/bin/id -Gn -- "$DSM_USER" 2>/dev/null)
if [[ " $GROUPS_LIST " != *' administrators '* ]]; then
    respond '403 Forbidden' 'Only DSM administrators can manage backup jobs.'
fi

source /var/packages/synosimpleusbmirror/target/lib/common.sh ||
    respond '503 Service Unavailable' 'The package is unavailable.'
take_lifecycle -s && [[ -f "$ENABLED" ]] ||
    respond '503 Service Unavailable' 'The package is starting or stopped.'

json_string() {
    local value=$1 code character escaped
    value=${value//\\/\\\\}
    value=${value//\"/\\\"}
    for (( code = 1; code < 32; code++ )); do
        printf -v escaped '\\u%04x' "$code"
        printf -v character '%03o' "$code"
        printf -v character '%b' "\\$character"
        value=${value//"$character"/"$escaped"}
    done
    printf '"%s"' "$value"
}

bad() { respond '400 Bad Request' "$1"; }
busy() { respond '409 Conflict' 'This job is being edited, is running, or is queued.'; }
failed() { respond '500 Internal Server Error' "$1"; }

existing_job() {
    open_job "$ID" && [[ -f "$JOB/config" ]] ||
        respond '404 Not Found' 'Job not found.'
}

send_usb_io() {
    local block="/sys/dev/block/$DRIVE_DEVICE" read_sectors written_sectors uptime
    [[ "$DRIVE_MOUNT_ID" =~ ^[0-9]+$ && "$DRIVE_DEVICE" =~ ^[0-9]+:[0-9]+$ ]] || return
    # FUSE mounts can have a virtual device number. Use their backing device.
    if [[ ! -r "$block/stat" && "$DRIVE_SOURCE" =~ ^/dev/([a-zA-Z0-9_-]+)$ ]]; then
        block="/sys/class/block/${BASH_REMATCH[1]}"
    fi
    # For a partition, report totals for the parent drive.
    if [[ -f "$block/partition" ]]; then block="$block/.."; fi
    read -r _ _ read_sectors _ _ _ written_sectors _ 2>/dev/null < "$block/stat" &&
        read -r uptime _ 2>/dev/null < /proc/uptime || return
    [[ "$read_sectors" =~ ^[0-9]+$ && "$written_sectors" =~ ^[0-9]+$ &&
       "$uptime" =~ ^[0-9]+([.][0-9]+)?$ ]] || return
    printf ',"usbIO":{"mount":"%s:%s","time":%s,"read":%s,"written":%s}' \
        "$DRIVE_MOUNT_ID" "$DRIVE_DEVICE" "$uptime" "$read_sectors" "$written_sectors"
}

send_list() {
    local config id separator='' RUN_STATUS RUN_UPDATED LAST_STARTED LAST_SUCCESS RUN_WARNING RUN_WARNING_THRESHOLD
    local drive_found drive_completed current scan=1
    lock_usb_scan -sn || scan=0
    headers '200 OK' 'application/json'
    printf '{"jobs":['
    for config in "$STATE"/jobs/*/config; do
        [[ -f "$config" ]] || continue
        JOB=${config%/config}
        id=${JOB##*/}
        load_job || continue
        load_status
        if active; then
            case "$RUN_STATUS" in waiting|running|cancelling|finalizing|checking) ;; *) RUN_STATUS=waiting ;; esac
        else
            case "$RUN_STATUS" in waiting|running|cancelling|finalizing|checking) RUN_STATUS=interrupted ;; esac
        fi
        drive_found=false drive_completed=
        if (( scan )) && find_drive 2>/dev/null; then
            drive_found=true
            drive_completed=$(read_usb_finish "$DRIVE" "$KEY") || drive_completed=
        fi
        printf '%s{"id":' "$separator"; json_string "$id"
        printf ',"name":'; json_string "$NAME"
        printf ',"status":'; json_string "$RUN_STATUS"
        printf ',"spaceThreshold":%s' "$SPACE_THRESHOLD"
        if [[ "$RUN_STATUS" == warning ]]; then
            printf ',"warning":'; json_string "$RUN_WARNING"
            if [[ -n "$RUN_WARNING_THRESHOLD" ]]; then printf ',"warningThreshold":%s' "$RUN_WARNING_THRESHOLD"; fi
        fi
        if [[ "$CHECK_USB" == 1 ]]; then printf ',"checkUsb":true'; fi
        if [[ "$RUN_STATUS" == running ]] &&
            IFS= read -r current 2>/dev/null < "$JOB/current-source" &&
            [[ "$current" =~ ^[1-9][0-9]*$ ]] && (( current <= ${#SOURCES[@]} )); then
            printf ',"currentSource":%s,"totalSources":%s' "$current" "${#SOURCES[@]}"
        fi
        printf ',"updated":'; json_string "$RUN_UPDATED"
        printf ',"lastStarted":'; json_string "$LAST_STARTED"
        printf ',"lastSuccess":'; json_string "$LAST_SUCCESS"
        printf ',"driveFound":%s,"driveCompleted":' "$drive_found"; json_string "$drive_completed"
        if (( ! scan )); then printf ',"usbPaused":true'; fi
        if [[ "$DRIVE_CONFLICT" == true ]]; then printf ',"driveConflict":true'; fi
        if [[ "$drive_found" == true ]]; then
            if [[ ",$DRIVE_OPTIONS," == *,ro,* ]]; then printf ',"readOnly":true'; fi
            send_usb_io
            if read_usb_space "$DRIVE" "$DRIVE_MOUNT_ID" "$SPACE_THRESHOLD"; then
                printf ',"usbSpace":{"usage":"%s","freeBytes":%s,"overLimit":%s}' \
                    "$USB_USAGE" "$USB_FREE_BYTES" "$USB_OVER_LIMIT"
            fi
        fi
        printf '}'
        separator=,
    done
    printf ']}\n'
}

send_choices() {
    local item separator=
    headers '200 OK' 'application/json'
    printf '{"sources":['
    for item in /volume[0-9]*/*; do
        source_visible "$item" || continue
        printf '%s{"path":' "$separator"
        json_string "$item"
        if source_valid "$item"; then printf ',"readable":true}'; else printf ',"readable":false}'; fi
        separator=,
    done
    printf '],"drives":['
    separator=
    if lock_usb_scan -sn; then
        for item in /volumeUSB*/usbshare*; do
            usb_valid "$item" || continue
            printf '%s' "$separator"; json_string "$item"; separator=,
        done
    fi
    printf ']}\n'
}

read_body() {
    local length="${CONTENT_LENGTH:-}"
    [[ "${CONTENT_TYPE:-}" == text/plain* && "$length" =~ ^[0-9]{1,6}$ ]] ||
        bad 'Invalid request.'
    (( 10#$length > 0 && 10#$length <= 65536 )) || bad 'Invalid request length.'
    IFS= read -r -N "$((10#$length))" BODY || bad 'Incomplete request.'
}

save() {
    local source folder temporary
    local -A selected=()
    read_body
    parse_job <<< "$BODY" &&
        [[ -n "$NAME" && ${#NAME} -le 240 && ! "$NAME" =~ [[:cntrl:]] ]] ||
        bad 'Check the backup name, 32-character FILEKEY, source shares and warning threshold (whole number from 1 to 100).'
    for source in "${SOURCES[@]}"; do
        source_valid "$source" || bad 'At least one source is unavailable or unreadable.'
        folder=${source##*/}
        [[ ! ${selected["$folder"]+yes} ]] || bad 'Two selected shares have the same destination name.'
        selected["$folder"]=1
    done
    if [[ "$ACTION" == prepare && -z "$ID" ]]; then
        ID=$(random_key) || failed 'Could not allocate a job ID.'
        respond '200 OK' "$ID"
    elif [[ "$ACTION" == create ]]; then
        open_job "$ID" && mkdir -- "$JOB" || failed 'Could not create the job.'
    elif [[ -z "$ID" ]]; then
        ID=$(random_key) && open_job "$ID" && mkdir -- "$JOB" || failed 'Could not create the job.'
    else
        existing_job
    fi
    take_job || busy
    if [[ "$ACTION" == prepare ]]; then respond '200 OK' "$ID"; fi
    temporary=$(mktemp "$JOB/config.XXXXXX") || failed 'Could not open the file.'
    if ! job_text > "$temporary" ||
        ! mv -f -- "$temporary" "$JOB/config"; then
        rm -f -- "$temporary"
        failed 'Could not save the job.'
    fi
    respond '200 OK' "$ID"
}

create_marker() {
    read_body
    existing_job
    take_job || busy
    load_job || failed 'Could not read the job.'
    lock_usb_scan -sn || respond '409 Conflict' 'A USB file system check is in progress.'
    usb_valid "$BODY" && cd -- "$BODY" || bad 'Select a connected USB drive.'
    take_drive "$USB_DEVICE" -n || respond '409 Conflict' 'This USB drive is in use.'
    usb_valid "$BODY" && [[ "$BODY" -ef . ]] || bad 'The USB drive changed.'
    if [[ ! -L ".drvky-mirror-$KEY" && -f ".drvky-mirror-$KEY" ]]; then
        respond '200 OK' 'The key file already exists.'
    fi
    [[ ! -e ".drvky-mirror-$KEY" && ! -L ".drvky-mirror-$KEY" ]] ||
        bad 'Another item already uses this file name.'
    (set -o noclobber; : > ".drvky-mirror-$KEY") ||
        failed 'Could not create the key file. Check USB write permissions.'
    respond '200 OK' 'Key file created.'
}

prepare_repair() {
    local ticket temporary
    existing_job
    take_job || busy
    load_job || failed 'Could not read the job.'
    lock_usb_scan -sn || respond '409 Conflict' 'A USB file system check is in progress.'
    find_drive 2>/dev/null || respond '409 Conflict' 'Connect exactly one drive with the key file for this job.'
    take_drive "$DRIVE_DEVICE" -n || respond '409 Conflict' 'This USB drive is in use.'
    ticket=$(random_key) && temporary=$(mktemp "$JOB/repair.XXXXXX") ||
        failed 'Could not prepare USB repair.'
    # Bind this short-lived, single-use request to the exact mount shown in
    # the confirmation dialog, even if a rotating drive has the same key.
    printf '%s %s %s %s\n' "$ticket" "$KEY" "$DRIVE_MOUNT_ID:$DRIVE_DEVICE" "$(date +%s)" > "$temporary" &&
        mv -f -- "$temporary" "$JOB/repair-ticket" || failed 'Could not prepare USB repair.'
    headers '200 OK' 'application/json'
    printf '{"ticket":"%s","key":"%s","mount":"%s","path":' "$ticket" "$KEY" "$DRIVE_MOUNT_ID:$DRIVE_DEVICE"
    json_string "$DRIVE"
    printf '}\n'
}

start_job() {
    existing_job
    take_job || busy
    load_job || failed 'Could not read the job.'
    [[ "$CHECK_USB" == 0 ]] || respond '409 Conflict' 'Use the authorized DSM task for this backup.'
    begin_run || failed 'Could not initialize the backup run.'
    if command -v setsid >/dev/null 2>&1; then
        nohup setsid "$TARGET/bin/run-backup" web "$ID" </dev/null >>"$JOB/last.log" 2>&1 &
    else
        nohup "$TARGET/bin/run-backup" web "$ID" </dev/null >>"$JOB/last.log" 2>&1 &
    fi
    respond '202 Accepted' 'Backup requested.'
}

stop_job() {
    local pid started phase
    existing_job
    take_control || failed 'Could not open the job to cancel it.'
    active || respond '409 Conflict' 'This backup has already stopped.'
    IFS= read -r phase < "$JOB/status" || failed 'Could not read the status.'
    case "$phase" in
        cancelling) respond '202 Accepted' 'Cancellation has already been requested.' ;;
        finalizing) respond '409 Conflict' 'The backup is already finalizing and flushing pending writes.' ;;
        checking) respond '409 Conflict' 'A file system check cannot be cancelled.' ;;
        waiting|running) ;;
        *) respond '409 Conflict' 'This backup is already stopping.' ;;
    esac
    read -r pid started < "$JOB/worker" 2>/dev/null &&
        proc_identity "$pid" && [[ "$PROC_GROUP" == "$pid" && "$PROC_START" == "$started" &&
        "$JOB/run.lock" -ef "/proc/$pid/fd/9" ]] ||
        respond '409 Conflict' 'The backup process group is still starting.'

    write_status cancelling || failed 'Could not save cancellation status.'
    if ! kill -TERM -- "-$pid" 2>/dev/null; then
        if active; then write_status "$phase"; fi
        respond '409 Conflict' 'Could not signal the backup process.'
    fi
    respond '202 Accepted' 'Cancellation requested.'
}

ACTION=${QUERY_STRING%%=*}
ID=
[[ "$QUERY_STRING" != *=* ]] || ID=${QUERY_STRING#*=}
case "${REQUEST_METHOD:-}:$ACTION" in
    GET:list) send_list ;;
    GET:choices) send_choices ;;
    GET:key)
        key=$(random_key) || failed 'Could not generate a FILEKEY.'
        respond '200 OK' "$key"
        ;;
    GET:edit)
        existing_job
        load_job || failed 'Could not load the job.'
        headers '200 OK' 'text/plain'
        job_text
        ;;
    GET:log)
        existing_job
        headers '200 OK' 'text/plain'
        [[ ! -f "$JOB/last.log" ]] || tail -c 131072 -- "$JOB/last.log"
        ;;
    GET:rights-result)
        [[ "$ID" =~ ^[a-f0-9]{32}$ ]] || bad 'Invalid run ID.'
        [[ -f "$STATE/rights/$ID.result" ]] || respond '404 Not Found' 'The run has no result yet.'
        headers '200 OK' 'text/plain'
        cat -- "$STATE/rights/$ID.result"
        ;;
    POST:rights-clear)
        [[ "$ID" =~ ^[a-f0-9]{32}$ ]] || bad 'Invalid run ID.'
        rm -f -- "$STATE/rights/$ID.result" || failed 'Could not remove the result file.'
        respond '200 OK' ''
        ;;
    POST:save|POST:prepare|POST:create) save ;;
    POST:marker) create_marker ;;
    POST:repair-target) prepare_repair ;;
    POST:start) start_job ;;
    POST:stop) stop_job ;;
    POST:delete)
        existing_job
        take_job || busy
        rm -rf -- "$JOB" || failed 'Could not delete the job.'
        respond '200 OK' 'Job deleted.'
        ;;
    *) respond '404 Not Found' 'Unknown action.' ;;
esac
