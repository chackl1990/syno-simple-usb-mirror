# SynoSimpleUSBMirror

Mirror Synology shared folders to USB drives identified by a per-job key file. Schedule backups, view live logs, and cancel jobs from the DSM desktop.

## Install and use

Requires Synology DSM 7.4 or later and a DSM administrator account. The SPK is architecture-independent.

1. **Connect to DSM over HTTPS.** Open `https://<NAS-IP>:5001` and sign in with a DSM administrator account. Port `5001` is the default HTTPS port.

2. **Install the SPK.** Download the `.spk` from [Releases](../../releases). In DSM, open **Package Center → Manual Install**, click **Browse**, and select the downloaded file. Review the package information and click **Apply**.

3. **Connect the USB drive.** If you want to format it first, choose a file system your NAS can write to. **exFAT** has been tested with SynoSimpleUSBMirror. Formatting erases existing data on the drive.

4. **Grant share permissions.** Open **SynoSimpleUSBMirror** from the DSM main menu. Expand **NAS shared folders and grant share permissions** and click **Grant share permissions**. Enter your DSM password, click **Confirm and run**, and wait for confirmation. DSM runs the app under a restricted package account, so an administrator must grant it read access to NAS shared folders and read/write access to mounted USB drives.

5. **Create a backup job.** Click **Create backup**, enter a name, and select the source shares. The app generates a key for the job. You can edit it using exactly 32 characters from `a-z` and `0-9`. Click **Save**.

6. **Create the key file.** On the saved job, open **Actions → Key file**, select the destination USB drive, and click **Create**. The app writes `.drvky-mirror-<FILEKEY>` to the root of the drive so it can identify the destination for that job.

7. **Run or schedule the backup.** Once the app recognizes the drive, choose **Actions → Run** to start a backup. To set up a weekly task in DSM Task Scheduler, choose **Actions → Schedule**. Schedule changes require HTTPS and DSM password confirmation.

### Check for updates

When you open the app, your browser checks GitHub once for the latest stable release. The check omits DSM credentials and skips pre-releases. If a newer SPK is available, choose **Later** to dismiss the message until the next launch, **Open Github Release Page** to read the release notes, or **Download from Github** to save the SPK. Install it through **Package Center → Manual Install**. Backups work even when GitHub is unreachable.

### Monitor backups

Use **Actions → Log** to follow progress or **Actions → Cancel** to stop a queued or running job. The table refreshes every five seconds while the app window is visible.

| Column | What it shows |
| --- | --- |
| **Status** | The job state. **Running (2/5)** means the job is processing the second of five selected shares. |
| **USB drive** | **Drive not found**, **Not yet completed**, or **Last completed** with the date and time recorded on the drive. |
| **Last started** | When the NAS accepted the latest run, even if it then had to wait for the USB drive. |
| **Last successful completion** | When the latest successful run finished. |

The NAS stores both job timestamps.

### How mirroring works

Each selected share is mirrored into a folder with the same name at the root of the USB drive. After a successful copy pass, the app removes files from the mirror folder if they no longer exist in the source. Keep unrelated files outside the mirror folders. The app flushes pending writes before reporting success.

| USB path | Purpose |
| --- | --- |
| `/.drvky-mirror-<FILEKEY>` | Identifies the drive for a job |
| `/<share-name>/` | Mirror of the source share |
| `/.mirror-log-<FILEKEY>/YYYY-MM-DD-HH-MM-SS.log` | Run log named for the mirror start time |
| `/.finish-mirror-<FILEKEY>.txt` | Last successful completion time |

Deleting a job keeps its USB files. During uninstall, selecting **Delete app settings** removes jobs and local logs from the NAS. USB data is kept.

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

On GitHub, push a tag matching the version in `src/spk/INFO`. Include the build suffix for a build-only release, for example `v1.3.5-0014`. The workflow tests and builds the package, then creates a draft GitHub release with the SPK and its SHA-256 checksum.
