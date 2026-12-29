# Web checks GitHub Action

Free website checks on every pull request or deploy, from [Web checks](https://webchecks.app): AI visibility, security,
accessibility, design, performance, sport blocks, SEO, and broken links. Fail the build when a score drops, and see the results in one pull
request comment. No key, no sign-up.

## Use it

After your preview deploy, check the preview and compare it with your live site:

```yaml
name: Web checks
on: pull_request

permissions:
  pull-requests: write

jobs:
  webchecks:
    runs-on: ubuntu-latest
    steps:
      # …your deploy step, giving the preview's address
      - uses: simpleandpretty/webchecks-action@v1
        with:
          url: ${{ steps.deploy.outputs.url }}
          compare-to: example.com
          checks: accessibility,performance,design
          fail-on-drop: 5
```

Or check your live site after each deploy, and fail under a score:

```yaml
- uses: simpleandpretty/webchecks-action@v1
  with:
    url: example.com
    fail-under: 90
```

## Inputs

| Input          |                                                                                                                                                              |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `url`          | The page to check. Required.                                                                                                                                 |
| `checks`       | Checks separated by commas: `ai-visibility`, `security`, `accessibility`, `design`, `performance`, `sport-blocks`, `seo`, `broken-links`. All when left out. |
| `fail-under`   | Fail when any check scores under this number (0 to 100).                                                                                                     |
| `fail-on`      | Fail when any issue is `needs-fixing`, or `worth-fixing` (or worse).                                                                                         |
| `fail-on-drop` | Fail when a check drops by more than this many points, compared with `compare-to`, or else with the address's last check.                                    |
| `compare-to`   | Another address to compare with, such as your live site when `url` is a preview.                                                                             |
| `comment`      | Post the results on the pull request as one comment, updated on each run. On by default; `false` turns it off.                                               |
| `lang`         | Language of the results: `en`, `es`, `fr`, `de`, `it`, or `pt`.                                                                                              |
| `api-key`      | A free [Web checks API key](https://webchecks.app/integrations/api#key), from a secret. Optional: see Limits.                                                |
| `github-token` | Token for the comment. The workflow's own token by default; it needs `pull-requests: write`.                                                                 |

The results also go in the run's summary. Pull requests from forks get a read-only token, so there the Action skips the
comment and leaves a warning.

## Outputs

`score` (across the checks that ran, Sport blocks left out), `scores` (each check's score as JSON), `report-url` (the
report for all the checks, or for the one check; empty when a few ran), and `failed` (`true` when a threshold failed).

## Limits

The same as on webchecks.app, and shared with it: a few checks a minute and 10 fresh checks a day for each check from
one connection, and 10 a day of the same address. A check of the same address in the last 10 minutes comes back straight
away and doesn't count. Each fresh check saves a public report for 7 days.

GitHub's hosted runners share their addresses with other people's workflows, so "one connection" can be many
projects. A free [API key](https://webchecks.app/integrations/api#key) gives your workflow its own 10 a day. Save it as
a secret and pass it in:

```yaml
- uses: simpleandpretty/webchecks-action@v1
  with:
    url: example.com
    api-key: ${{ secrets.WEBCHECKS_API_KEY }}
```

Guide: [webchecks.app/integrations/github-action](https://webchecks.app/integrations/github-action). Questions or
problems: [webchecks.app/help](https://webchecks.app/help).

Made by [Simple & Pretty](https://simpleandpretty.co). MIT licence.
