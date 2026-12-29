([.jobs[] | select(.name == "build-push" and .conclusion == "success")] | length > 0) and
  ([.jobs[] | select(.conclusion == "success" and (.name == "release" or (.name | startswith("release /"))))] | length > 0)
