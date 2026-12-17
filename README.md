# SynoSimpleUSBMirror

Mirror Synology shared folders to USB drives identified by a per-job key file. Schedule backups, view live logs, and cancel jobs from the DSM desktop.

## Install and use

Requires Synology DSM 7.4 or later and a DSM administrator account. The SPK is architecture-independent.

1. Download the `.spk` from [Releases](../../releases) and install it with **Package Center → Manual Install**.
2. Open **SynoSimpleUSBMirror** from the DSM main menu. Connect the USB drive and expand **NAS shared folders and grant share permissions**. Use **Grant share permissions** to give the package account read access to NAS shares and read/write access to mounted USB shares.
3. Create a backup job, select the source shares, and save it. Each job gets an editable 32-character key. Choose **Actions → Key file** on the saved job to link the USB drive.
4. Open **Actions** to **Run** the job or set a weekly **Schedule** in DSM Task Scheduler. Changing schedules and running the permissions tool from the app require HTTPS and DSM password confirmation.
5. Check the run state in **Status**. Use **Actions → Log** for progress or **Actions → Cancel** to stop a queued or running job.

The job table refreshes every five seconds while the app window is visible. **USB drive** reports whether the drive is connected and when a backup was last completed on it. **Last started** records when a run is accepted, including time spent waiting for the drive. **Last successful completion** records the latest successful run. Both times are stored on the NAS.

Each selected share is mirrored into a same-name folder at the USB root. Files removed from a source are also removed from its mirror folder after a successful copy pass. Keep unrelated files outside the mirror folders. The app flushes pending writes before reporting success.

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

On GitHub, push a tag matching the version in `src/spk/INFO`. Include the build suffix for a build-only release, for example `v1.3.5-0014`. The workflow tests and builds the package, then creates a draft GitHub release with the SPK and its SHA-256 checksum.
