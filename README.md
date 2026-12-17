# SynoSimpleUSBMirror

Mirror Synology shared folders to USB drives with scheduled jobs, live logs, and cancellation in the DSM desktop.

## Install and use

Requires Synology DSM 7.4 or later and a DSM administrator account. The SPK is architecture-independent.

1. Download the `.spk` from [Releases](../../releases) and install it with **Package Center → Manual Install**.
2. Open **SynoSimpleUSBMirror** from the DSM main menu. Connect the USB drive and expand **NAS shared folders**. Use **Grant share permissions** to give the package account read access to NAS shares and read/write access to mounted USB shares.
3. Create a backup job, select the source shares, and save it. Each job gets an editable 32-character key. Use **Key file** on the saved job to link the USB drive.
4. Choose **Run** or add a weekly **Schedule** in DSM Task Scheduler. Changing schedules and running the permissions tool from the app require HTTPS and DSM password confirmation.
5. Check job status and progress under **Log**. Use **Cancel** to stop a queued or running job.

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

On GitHub, push a `vMAJOR.MINOR.PATCH` tag that matches the version in `src/spk/INFO` before the package build suffix. The workflow tests and builds the package, then creates a draft GitHub release with the SPK and its SHA-256 checksum.
