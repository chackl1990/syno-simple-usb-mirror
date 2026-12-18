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

1. **Connect to DSM over HTTPS.** Open `https://<NAS-IP>:5001` and sign in with a DSM administrator account. Port `5001` is the default HTTPS port.

2. **Install the SPK.** Download the `.spk` from [Releases](../../releases). In DSM, open **Package Center → Manual Install**, click **Browse**, and select the downloaded file. Review the package information and click **Apply**.

3. **Connect the USB drive.** If you want to format it first, choose a file system your NAS can write to. **exFAT** has been tested with SynoSimpleUSBMirror. Formatting erases existing data on the drive.

4. **Grant share permissions.** Open **SynoSimpleUSBMirror** from the DSM main menu. Expand **NAS shared folders and grant share permissions** and click **Grant share permissions**. Enter your DSM password, click **Confirm and run**, and wait for confirmation. DSM runs the app under a restricted package account, so an administrator must grant it read access to NAS shared folders and read/write access to mounted USB drives.

5. **Create a backup job.** Click **Create backup**, enter a name, and select the source shares. The app generates a drive identifier (`FILEKEY`) for the job. You can edit it using exactly 32 characters from `a-z` and `0-9`. Click **Save**.

6. **Create the key file.** On the saved job, open **Actions → Key file**, select the destination USB drive, and click **Create**. The app writes `.drvky-mirror-<FILEKEY>` to the root of the drive so it can identify the destination for that job.

7. **Run or schedule the backup.** Once the app recognizes the drive, choose **Actions → Run** to start a backup. To set up a weekly task in DSM Task Scheduler, choose **Actions → Schedule**. Schedule changes require HTTPS and DSM password confirmation.

### Monitor backups

Use **Actions → Log** to follow progress or **Actions → Cancel** to stop a queued or running job. The table refreshes every five seconds while the app window is visible.

| Column | What it shows |
| --- | --- |
| **Status** | The job state, such as **Queued**, **Running**, or **Succeeded**. |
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
python3 build.py
```

The SPK is written to `dist/`. The tests use simulated DSM services. Test installation, USB access, and email delivery on DSM before deployment.

To publish a build, push a new version tag matching `src/spk/INFO`. Use a suffix such as `-rc.5` for pre-releases (for example `1.3.5-0019-rc.5`). Tags without an `-alpha.N`, `-beta.N` or `-rc.N` suffix publish stable releases. A leading `v` and the DSM build number are optional. Local builds stay in `dist/`.

GitHub Actions runs the tests, uploads the SPK directly to the release draft and verifies its SHA-256 checksum before publishing. It downloads the public asset and compares it byte for byte with the build. Only then does it remove older published pre-releases and their tags. Stable releases, drafts and unrelated tags are preserved.
