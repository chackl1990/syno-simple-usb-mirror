## SynoSimpleUSBMirror v1.3.5 (build 0021) — RC 7

Download the `.spk` under **Assets** and install it using **Package Center → Manual Install** in DSM 7.4 or later. Use a separate test drive when trying deletion or file system repair.

> [!WARNING]
> Backups are unencrypted and have no version history. The key file only identifies the destination. It contains no encryption key. Synchronization can overwrite or delete files on the destination.

### New in RC7

- **Actions → Log** fills the available space and resizes with the DSM window. The job list and log scroll independently when space is limited.
- **Auto-scroll** follows new entries by default. Switch it off next to **Close** to keep your reading position while the log updates. Switch it back on to jump to the latest entry.
- The log controls stay together even with long job names. In-app **Help** includes the new control.

**Upgrading from RC3** — To enable detailed repair logs for older jobs with USB checks enabled, open **Actions → Edit**, confirm with your DSM password over HTTPS and save once. Existing schedules are preserved.
