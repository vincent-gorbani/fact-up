# Fact-up website

- `site.json`: the YouTube channel (link, @handle or channel id) and the public contact email.
- `videos.json` and `thumbs/`: filled in by `node scripts/update.mjs` from the channel's public feed. No API key needed. Each video becomes a post, with its YouTube description as the text.
- `top.json`: the top 10, ranked once a day by Wikipedia readership of each video's topic over 30 days.
- `topics.json`: corrections, if a video was matched to the wrong Wikipedia article: `{ "videoId": "Octopus" }`.
- `demo/`: sample posts for the preview. The live site does not include them.
- `.github/workflows/update.yml`: on GitHub, checks for new uploads every hour and publishes with GitHub Pages (Settings > Pages > Source: GitHub Actions).
- Domain: fact-up.com, set under Settings > Pages > Custom domain.

The feed lists the latest 15 uploads. Older ones stay once saved; delete an entry from `videos.json` to remove it.
