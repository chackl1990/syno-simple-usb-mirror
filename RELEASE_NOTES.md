## SynoSimpleUSBMirror v1.3.5 (build 0019) — RC 5

Download the `.spk` under **Assets** and install it using **Package Center → Manual Install** in DSM 7.4 or later. Use a separate test drive when trying deletion or file system repair.

### New in RC5

- **Usage** and **Free Space** follow **USB write**. The table shows live usage in percent and available space in MB, GB or TB for each job's destination partition.
- Manual and scheduled backups issue a warning when usage exceeds 90% after copying and any optional repair. The check uses the unrounded value. Exactly 90% is fine.
- The app reports **Succeeded with warning**, notifies DSM administrators and records the warning in the logs. If a repair tool is also missing, the message includes both reasons.

RC5 includes the previous test builds' per-share progress, USB transfer rates, optional deletion before copying, forced sync, optional offline repair with detailed logs and update checks for stable releases only.

**Upgrading from RC3** — To enable detailed repair logs for older jobs with USB checks enabled, open **Actions → Edit**, confirm with your DSM password over HTTPS and save once. Existing schedules are preserved.
