## SynoSimpleUSBMirror v1.3.5 (build 0020) — RC 6

Download the `.spk` under **Assets** and install it using **Package Center → Manual Install** in DSM 7.4 or later. Use a separate test drive when trying deletion or file system repair.

> [!WARNING]
> Backups are unencrypted and have no version history. The key file only identifies the destination. It contains no encryption key. Synchronization can overwrite or delete files on the destination.

### New in RC6

- Set a separate USB space warning for each job in **Create backup** or **Actions → Edit**. The default is 90% for new and existing jobs. Choose a whole percentage from 1 to 100. Setting 100% turns off space warnings for that job.
- Both manual and scheduled backups warn only above the exact threshold. The status remembers the threshold in effect at the end of the run.
- Open **Help** for offline instructions. The main view now shows the safety notice in place of the repeated app title. Setup and key file dialogs include tips for using the mirror safely.
- To rotate offline copies, use the same job's key file on several drives and connect only one at a time. The **USB drive** column indicates when multiple connected drives match and the job cannot run.

**Upgrading from RC3** — To enable detailed repair logs for older jobs with USB checks enabled, open **Actions → Edit**, confirm with your DSM password over HTTPS and save once. Existing schedules are preserved.
