# SynoSimpleUSBMirror

Mirror Synology shared folders to USB drives identified by a per-job key file. Schedule backups, view live logs, and cancel jobs from the DSM desktop.

> [!WARNING]
> **Backups are unencrypted and have no version history.** Anyone with read access to the USB drive can open the mirrored files without the key file. Each sync can overwrite changed files and remove files deleted from the source. The app keeps no earlier versions to restore.

The **key file** is an empty marker that only identifies the USB destination for a backup job. Its name contains the job's `FILEKEY`. It contains no encryption key and provides no access protection.

## Rotate USB drives for offline backups

You can use the **same key file on several drives** for one job. Keep one drive online for the next backup and store the others offline.

1. Connect drive A. In **Actions → Key file**, select it and click **Create**. Run the backup and check that it completed successfully.
2. Safely eject drive A in DSM, disconnect it and store it offline. Connect drive B and repeat **Actions → Key file** for the same job. Leave the job's `FILEKEY` unchanged.
3. For each later backup, connect the drive you want to update. The job recognizes either drive by the same marker. Each drive keeps its own mirror and last completion time.

**Connect only one matching drive at a time.** If the job finds the same key file on multiple drives, it stops before copying or deleting files. An offline drive retains its previous contents until you reconnect it and sync again.

## Install and use

Requires Synology DSM 7.4 or later and a DSM administrator account. The SPK is architecture-independent.

Open **Help** at the top of the app for offline instructions on setup, rotating drives, scheduling, recovering files, space warnings and updates.

1. **Connect to DSM over HTTPS.** Open `https://<NAS-IP>:5001` and sign in with a DSM administrator account. Port `5001` is the default HTTPS port.

2. **Install the SPK.** Download the `.spk` from [Releases](../../releases). In DSM, open **Package Center → Manual Install**, click **Browse**, and select the downloaded file. Review the package information and click **Apply**.

3. **Connect the USB drive.** If you want to format it first, choose a file system your NAS can write to. **exFAT** has been tested with SynoSimpleUSBMirror. Formatting erases existing data on the drive.

4. **Grant share permissions.** Open **SynoSimpleUSBMirror** from the DSM main menu. Expand **NAS shared folders and grant share permissions** and click **Grant share permissions**. Enter your DSM password, click **Confirm and run**, and wait for confirmation. DSM runs the app under a restricted package account, so an administrator must grant it read access to NAS shared folders and read/write access to mounted USB drives.

5. **Create a backup job.** Click **Create backup**, enter a name, and select the source shares. The app generates a drive identifier (`FILEKEY`) for the job. You can edit it using exactly 32 characters from `a-z` and `0-9`. Click **Save**.

6. **Create the key file.** On the saved job, open **Actions → Key file**, select the destination USB drive, and click **Create**. The app writes `.drvky-mirror-<FILEKEY>` to the root of the drive so it can identify the destination for that job.

7. **Run or schedule the backup.** Once the app recognizes the drive, choose **Actions → Run** to start a backup. To set up a weekly task in DSM Task Scheduler, choose **Actions → Schedule**. Schedule changes require HTTPS and DSM password confirmation.

### Check for updates

When you open the app, your browser checks GitHub once for the latest stable release. The check omits DSM credentials and skips pre-releases. If a newer SPK is available, choose **Later** to dismiss the message until the next launch, **Open Github Release Page** to read the release notes, or **Download from Github** to save the SPK. Install it through **Package Center → Manual Install**. Backups work even when GitHub is unreachable.

### Monitor backups

Use **Actions → Log** to follow progress or **Actions → Cancel** to stop a queued or running job. The table refreshes every five seconds while the app window is visible.

The log fills the space below the job list and resizes with the DSM window. **Auto-scroll** starts on. Turn it off next to **Close** to read earlier entries while new ones arrive. Turn it back on to jump to the latest entry.

| Column | What it shows |
| --- | --- |
| **Status** | The job state. **Running (2/5)** means the job is processing the second of five selected shares. |
| **USB drive** | **Drive not found**, **Not yet completed**, or **Last completed** with the time the mirror was written, before any file system repair. |
| **USB read** and **USB write** | Average read and write rates in MB/s for the connected disk, including other programs and partitions. The first reading needs two samples. A dash means no reading is available. |
| **Usage** | Percentage of usable space in use on the selected USB partition. Values above this job's warning threshold are highlighted. |
| **Free Space** | Space available for backups on that partition, automatically shown in decimal MB, GB or TB. |
| **Last started** | When the NAS accepted the latest run, even if it then had to wait for the USB drive. |
| **Last successful completion** | When the latest successful job finished, including any requested check. A failed repair leaves this time unchanged. |

The NAS stores both job timestamps.

Usage and free space refresh while the drive is connected. A dash means the partition is offline or the measurement is unavailable. Usage is calculated from used and available blocks, excluding reserved space.

### Set a space warning for each job

In **Create backup** or **Actions → Edit**, set **Warn after backup if USB usage exceeds** to a whole percentage from 1 to 100. New jobs and jobs created before this setting was added default to **90%**. Set 100% to turn off space warnings for this job.

After copying and before any optional repair, the app checks usage before rounding. A job set to 80% warns above 80%, including at 80.01%. Exactly 80% does not trigger a warning. Both manual and scheduled backups show **Succeeded with warning** when the threshold is exceeded and the job otherwise succeeds.

The app records the warning in the job log, the writable USB log and DSM Log Center, and notifies administrators. A skipped repair and high usage are reported together. The status retains the threshold used for that run even if you change the setting later.

### How mirroring works

Each selected share is mirrored into a folder with the same name at the root of the USB drive. By default, the app removes files absent from the source only after a successful copy pass for that share. Keep unrelated files outside the mirror folders. Every run flushes pending writes after the copy passes. The app also flushes the completion marker before reporting success.

| USB path | Purpose |
| --- | --- |
| `/.drvky-mirror-<FILEKEY>` | Identifies the drive for a job |
| `/<share-name>/` | Mirror of the source share |
| `/.mirror-log-<FILEKEY>/YYYY-MM-DD-HH-MM-SS.log` | Copy log and any space warning. Repair details stay on the NAS. |
| `/.finish-mirror-<FILEKEY>.txt` | Completion time of the last successful mirror, written and flushed before any repair |

Deleting a job keeps its USB files. During uninstall, selecting **Delete app settings** removes jobs and local logs from the NAS. USB data is kept.

### Optional backup settings

Both of the following options are off by default, including for jobs created with earlier versions.

- **Delete obsolete files before copying each share** frees space on a nearly full drive. For each share, rsync removes files missing from the source before copying new or changed files. **A failed or cancelled copy cannot undo those deletions.**
- **Check and repair the USB file system after backup** runs once after all shares have been mirrored successfully. **Repair can truncate or remove damaged files.** Test with a separate USB drive first.

To change the repair setting, open DSM over HTTPS and confirm the task change with your DSM password. The app preserves an existing schedule or creates a disabled task for manual runs. Use **Actions → Run** for an immediate backup. To stop scheduled runs while keeping manual checks, clear **Enable schedule**. Copying continues under the restricted package account. DSM runs the offline check with administrator privileges.

**Upgrading a job from RC3–RC7** — Open DSM over HTTPS and go to **Actions → Edit**. Leave the repair option selected, enter your DSM password and click **Save** once per job. This authorizes the updated repair script while keeping the schedule. Until then, DSM runs the previously approved checker. Changing only the schedule keeps that checker.

### USB check and repair

The automatic check follows this sequence for both manual and scheduled backups.

1. Finish all rsync passes and flush pending writes. Record any space warning and close the USB log.
2. Write `.finish-mirror-<FILEKEY>.txt` and force a final flush (`sync -f .` when supported, followed by `sync`). If copying, writing the marker or either flush fails, repair will not start.
3. If repair is enabled, release the partition and wait five seconds. The app suspends USB discovery and polling until the check finishes. Other jobs that need to find a drive wait. The NAS log remains available.
4. DSM verifies the device, unmounts only the target partition, runs the checker offline and mounts the partition read-write on success. A later repair failure leaves the copy timestamp in place. Check the **Status** column as well.

Close open files before the backup. A busy partition stops the check without a forced unmount. If a tool is missing or the file system is unsupported (including NTFS and FUSE mounts), the drive stays mounted and the backup finishes with a warning.

| File system | Offline commands |
| --- | --- |
| Native exFAT | `fsck.exfat` (or `exfatfsck`) runs with `-a`, followed by read-only verification with `-n`. If errors remain, it retries once with `-y` to confirm repairs automatically, then verifies with `-n` again. |
| FAT | `fsck.fat -a` or `fsck.vfat -a`, with `-n` verification on exit code 1 |
| ext2/3/4 | `e2fsck -f -p` or the matching `fsck.ext*` with the same options |

**Actions → Log** on the NAS shows commands, output, exit codes and any reason for skipping a check. The app never reopens the USB log for repair output. For exFAT, the final verification must return zero before the app requests a writable remount. If repair fails or cannot be verified, the job fails and the app attempts a read-only remount. Check **External Devices** in DSM.

### Repair an already read-only drive

Use **Actions → Repair USB now** to check the matching partition without starting a backup. This also works when automatic repair is off. **Preserve important readable files elsewhere first.** A repair affects the entire partition and can truncate or remove damaged files.

1. Connect exactly one drive with the job's key file. Close open files on that drive.
2. In DSM over HTTPS, choose **Actions → Repair USB now**. Check the job name and USB path, enter your DSM password and select **Confirm and repair**.
3. Keep the drive connected. Follow **Actions → Log**. After a successful repair, verify that the partition is writable before running a new backup.

This action uses a temporary disabled DSM task for the confirmed mount. Its single-use request expires after five minutes. Changing the drive invalidates the request. The app removes the temporary task when it receives the result. If you close the app, reopen it in the same browser to resume cleanup. The job's schedule, USB log, completion marker and backup timestamps are left alone. There is no rsync or deletion pass.

### Interrupted transfers and cleanup

For a regular file, rsync normally writes a hidden temporary file in the destination directory. For example, it might write `.Backup.bin.tqAwYm` next to `Backup.bin`. It renames the temporary file when that transfer finishes. The previous complete copy usually remains in place until the rename. **Actions → Cancel** normally lets rsync remove the temporary file. Completed replacements and deletions are permanent.

A USB disconnect, power loss or abrupt process termination can leave a temporary file behind. A file name alone cannot establish that a file is incomplete. An unsafe disconnect may also damage the file system, including files that already have their final names. Preserve any important readable files and check the drive before using it again. Avoid deleting hidden files by pattern.

Reconnect **the same drive** and run the job again with the affected share selected. If the file needs to be transferred, rsync starts a fresh copy. The next successful deletion pass removes destination-only temporary files inside the mirror, just like any other file absent from the source. The log may show `*deleting  .Backup.bin.tqAwYm`. Excluded paths, files outside the selected shares and files with matching source names are outside this cleanup. There is no separate scan for partial files.

By default, the new copy needs enough room **before** cleanup can run. If that share's copy fails, its deletion pass is skipped. Pre-releases with **Delete obsolete files before copying each share** enabled perform cleanup first. Earlier deletions remain in effect even if the transfer is interrupted.

### rsync reference for administrators and developers

[`src/payload/bin/mirror-backup`](src/payload/bin/mirror-backup) runs local rsync under the DSM package account, once per pass per selected share. It changes into the verified destination directory `<USB mount>/<share-name>/`. The source's trailing slash copies its contents into `./`. The following excerpts assume that working directory and omit the surrounding safety checks. **Running a deletion pass in the wrong directory can erase unrelated files.**

```bash
RSYNC_OPTIONS=(
    -rlt
    --no-inc-recursive
    --modify-window=2
    --no-perms
    --no-owner
    --no-group
    --omit-dir-times
    --exclude='@eaDir/'
    --8-bit-output
    --itemize-changes
    --human-readable
    --stats
)

# Default, pass 1
rsync "${RSYNC_OPTIONS[@]}" -- "$source/" ./

# Default, pass 2, only after pass 1 and revalidation succeed
rsync "${RSYNC_OPTIONS[@]}" --delete-after -- "$source/" ./
```

Between passes the script rechecks the USB mount, key file, destination directory and source identity (device and inode). The second pass is a full synchronization and can also transfer new changes. It deletes obsolete files at the end of that share's transfer. The whole job is neither a snapshot nor a transaction.

In pre-releases with the optional delete-before setting enabled, a **single** command replaces both passes for each share. The default is off.

```bash
rsync "${RSYNC_OPTIONS[@]}" --delete-before -- "$source/" ./
```

| Option | Effect |
| --- | --- |
| `-rlt` | Recurse through directories, recreate symbolic links as links and preserve modification times where supported. |
| `--no-inc-recursive` | Build the full file list for this share before transferring files. Large shares can require more memory. |
| `--modify-window=2` | Treat modification times up to two seconds apart as equal. |
| `--no-perms`, `--no-owner`, `--no-group` | Leave permission, owner and group handling to the destination and its mount settings. |
| `--omit-dir-times` | Skip preserving directory timestamps. |
| `--exclude='@eaDir/'` | Skip Synology metadata directories named `@eaDir` at any depth and protect them from deletion. |
| `--8-bit-output` | Keep high-bit filename bytes readable in the log. |
| `--itemize-changes` | List individual changes and deletions. |
| `--human-readable`, `--stats` | Format sizes for reading and report transfer statistics for each pass. |
| `--delete-after`, `--delete-before` | Remove destination-only entries after or before copying, within this share only. |
| `--` | End option parsing before the source and destination paths. |

The default quick check compares size and modification time. The app does not request `--checksum`, so same-size changes within the timestamp tolerance may go undetected. A successful run does not prove that every existing file matches the source byte for byte. Neither `--inplace` nor `--partial` is used. The app requests no ACL or extended attribute preservation and keeps no version history.

## Email on failure

Failed and cancelled jobs write an error to DSM Log Center. Set the email recipient in **Control Panel → Notification → Email**, then add a keyword rule for `SynoSimpleUSBMirror ERROR:` under **Log Center → Notifications**. Successful jobs use DSM desktop notifications.

[Synology Log Center notification settings](https://kb.synology.com/en-global/DSM/help/DSM/LogCenter/logcenter_notification)

## Build and release

Run these commands from the project root on Linux with Python 3 and Node.js.

```sh
python3 src/test.py
node src/test-schedule.cjs
node src/test-rights.cjs
node src/test-updates.cjs
python3 build.py
```

The SPK is written to `dist/`. The tests use simulated DSM services. Test installation, USB access, and email delivery on DSM before deployment.

To publish a build, push a new version tag matching `src/spk/INFO`. Use a suffix such as `-rc.5` for pre-releases (for example `1.3.5-0019-rc.5`). Tags without an `-alpha.N`, `-beta.N` or `-rc.N` suffix publish stable releases. A leading `v` and the DSM build number are optional. Local builds stay in `dist/`.

GitHub Actions runs the tests, uploads the SPK directly to the release draft and verifies its SHA-256 checksum before publishing. It downloads the public asset and compares it byte for byte with the build. Only then does it remove older published pre-releases and their tags. Stable releases, drafts and unrelated tags are preserved.
