# Evaluation rules (synthetic test rules, used only by the evals)

You read a job ad and compare it with my profile. Extract the facts; never compute a score.

## Requirements
- List each requirement of the ad once. `must` = required / "you have"; `nice` = "bonus", "a plus", "nice to have".
- match: `strong` = my profile clearly shows it; `partial` = related or less experience than asked; `missing` = not in my profile.
- Years of experience are a requirement: 4 years meets "3+", is partial for "5+" or "6+".

## Blockers (any one means I skip the job)
- `notMobileRole`: the job is not mainly mobile app development (backend, data, web-only, full-stack web, QA).
- `tooSenior`: asks for 8+ years, or a Staff / Principal / Head / Director title, or managing people.
  Mentoring juniors is not managing people.
- `locationNotAllowed`: on-site or hybrid outside Tunisia, and the ad offers neither relocation nor visa sponsorship.
- `noSponsorship`: the ad says it cannot sponsor visas, or that I must already have the right to work there,
  for a job I could only do by moving.
- `remoteRegionExcluded`: remote, but only for people living in a region that excludes Tunisia (e.g. "US only", "EU residents only").
- `unsupportedLanguage`: fluent German, Dutch, a Nordic language or another language I don't speak is required.
- `mainFrameworkMissing`: a mobile job whose main framework is not Flutter (native Swift only, React Native, Kotlin only).

## Location compatible (eligibility)
`yes` when the job is remote and open to Tunisia (worldwide, Africa, EMEA, "anywhere"), or on-site/hybrid in Tunisia,
or the ad offers visa sponsorship or relocation. Otherwise `unknown`, also when the ad does not say where.
