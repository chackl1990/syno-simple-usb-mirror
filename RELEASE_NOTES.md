## SynoSimpleUSBMirror v1.3.5 (build 0022) — RC 8

Download the `.spk` under **Assets** and install it using **Package Center → Manual Install** in DSM 7.4 or later. Use a separate test drive when trying deletion or file system repair.

> [!WARNING]
> Backups are unencrypted and have no version history. The key file only identifies the destination. It contains no encryption key. Synchronization can overwrite or delete files on the destination.

### New in RC8

- The app closes the USB log, writes the completion marker, forces a disk flush and waits five seconds before repair. USB discovery and polling pause for the check. The marker records the successful copy even if repair later fails. Check the job status for the final outcome.
- Repair output stays in **Actions → Log** on the NAS. The USB log closes before the check.
- exFAT repair now verifies the result of `-a` with `-n`. If errors remain, the app retries once with `-y` and verifies again. **This can shorten or remove damaged files.** If the result cannot be verified, the app attempts a read-only remount.
- **Actions → Repair USB now** also works on a read-only partition. Save important files elsewhere, close open files, verify the USB path and confirm with your DSM password over HTTPS. This action runs no backup and leaves the completion marker and backup timestamps unchanged. After a successful repair, the partition is mounted read-write.
- In-app **Help** and the README explain interrupted transfers, hidden temporary files and cleanup on the next sync. The README documents the rsync commands and flags.

**Upgrading from RC3–RC7** — In DSM over HTTPS, open **Actions → Edit** for each job with repair enabled. Enter your DSM password and click **Save** once to authorize the new checker. Until then, the previously approved checker remains active. Existing schedules are preserved.
