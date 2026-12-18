## SynoSimpleUSBMirror v1.3.7 (build 0025) — RC 1

Download the `.spk` under **Assets** and install it using **Package Center → Manual Install** in DSM 7.4 or later.

### Verify migrated DSM tasks

Version 1.3.6 could report success even if DSM changed the schedule or notification settings during **Update schedule**. RC1 reads the saved task back and checks the full schedule, including advanced recurrence rules, notification options and recipients, task identity, command and enabled state.

For jobs from 1.3.5 RC3–RC8 that still show **Update schedule**, open DSM over HTTPS, choose **Actions → Schedule** and confirm the update once. Ordinary backup schedules need no changes.

> [!IMPORTANT]
> If verification fails, DSM may already have changed the task. Check the schedule and notifications in **Control Panel → Task Scheduler** before the next backup. The app does not retry the change automatically.

If you already migrated a task using 1.3.6, review its settings once in DSM. RC1 cannot reconstruct the settings from before that migration.

> [!WARNING]
> Backups are unencrypted and have no version history. The key file only identifies the destination. It contains no encryption key. Synchronization can overwrite or delete files on the destination.
