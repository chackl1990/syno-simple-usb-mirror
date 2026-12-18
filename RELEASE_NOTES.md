## SynoSimpleUSBMirror v1.3.6 (build 0024)

Download the `.spk` under **Assets** and install it using **Package Center → Manual Install** in DSM 7.4 or later.

### What's new since 1.3.5

- Follow progress by share. **Running (2/5)** means the second of five selected shares is being mirrored. The live log resizes with the DSM window. Turn off **Auto-scroll** to read earlier entries.
- See USB read and write speeds, usage and free space while the drive is connected. Each job can warn you after a backup if usage exceeds its threshold. The default is **90%**.
- On a nearly full drive, you can enable **Delete obsolete files before copying each share**. This option is off by default. **A failed or cancelled copy cannot undo earlier deletions.**
- Backups flush pending writes, close the USB log, write the completion marker and force a final disk flush before reporting success. The drive stays mounted.
- Open **Help** for guidance on rotating USB drives, interrupted transfers and cleanup. The app checks GitHub for stable updates when it opens and offers a direct SPK download.

### Upgrading from a test build

> [!IMPORTANT]
> Version 1.3.6 omits the USB file system checks and repairs offered in 1.3.5 RC3–RC8. If you enabled automatic repair and still see **Update schedule**, the DSM task points to a removed script. **Update the task before the next scheduled backup or it will fail.**

Open DSM over HTTPS. For each affected job, choose **Actions → Schedule**, enter your DSM password and select **Update schedule**. This preserves the schedule, notifications and enabled or disabled state. Manual backups work immediately. Jobs upgraded from stable 1.3.5 or already updated in RC9 need no schedule changes.

> [!WARNING]
> Backups are unencrypted and have no version history. The key file only identifies the destination. It contains no encryption key. Synchronization can overwrite or delete files on the destination.
