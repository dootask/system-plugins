# MySQL Port Exposure

A handy admin utility for when you need a local database client, backup script, or BI tool to reach the system's internal MySQL database on demand.

## How to Use

- **Pick a Proxy Port**: Set an unused host **Proxy Port** in plugin settings and save—your external MySQL client can connect on that port right away.
- **Turn On Only When Needed**: Enable it while running inspections, backups, or data exports, then switch it off in Plugin Management the moment you finish.

## Security Notes

- **Avoid the default port**: This exposes your live database port. In production, use a non-default port instead of 3306 and restrict access with your firewall.
- **Don't leave it running unattended**: Unless you have an ongoing external connection need, disable the plugin once maintenance is complete.

<!-- github-only-start -->
---

## About DooTask

This plugin is built for **[DooTask](https://github.com/kuaifan/dootask)**, an open-source project collaboration and team messaging platform. Install it with one click from the DooTask App Store.

- Main Repository: [https://github.com/kuaifan/dootask](https://github.com/kuaifan/dootask)
- Website: [https://www.dootask.com](https://www.dootask.com)
<!-- github-only-end -->
