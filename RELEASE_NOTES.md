## SynoSimpleUSBMirror v1.3.5 (build 0023) — RC 9

Download the `.spk` under **Assets** and install it using **Package Center → Manual Install** in DSM 7.4 or later.

### Changes in RC9

- Removed automatic USB file system checks and repairs, the manual repair action and the associated administrator scripts. The app leaves the USB drive mounted.
- Backups still flush pending writes, finish the USB log, write the completion marker and force a final disk flush. The five-second wait is gone.
- Existing jobs retain their selected shares, drive identifiers, deletion settings, space warning thresholds and backup timestamps. Manual backups work immediately.

### Upgrade scheduled jobs from RC3–RC8

> [!IMPORTANT]
> If automatic repair was enabled, the existing DSM task points to a removed script. **Update the task before the next scheduled backup or it will fail.**

Open DSM over HTTPS. For each affected job, choose **Actions → Schedule**, enter your DSM password and select **Update schedule**. This changes the task command once and preserves the schedule, notifications and enabled or disabled state. Other backup schedules need no changes.

> [!WARNING]
> Backups are unencrypted and have no version history. The key file only identifies the destination. It contains no encryption key. Synchronization can overwrite or delete files on the destination.
