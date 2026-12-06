#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <fstream>
#include <iostream>
#include <random>
#include <vector>

struct Node {
  int feature = -1;
  int left = -1;
  int right = -1;
  int cut = 0;
  double value = 0;
};
struct Span {
  int begin, end;
};
constexpr int binCount = 32;

int main(int argc, char **argv) {
  if (argc != 8 && argc != 9) return 2;
  const int rows = std::atoi(argv[3]);
  const int cols = std::atoi(argv[4]);
  const int iterations = std::atoi(argv[6]);
  const int depth = std::atoi(argv[7]);

  std::vector<Span> groups;
  std::ifstream groupFile(argv[2]);
  int size, end = 0;
  while (groupFile >> size) {
    if (size <= 0 || end + size > rows) return 3;
    groups.push_back({end, end + size});
    end += size;
  }
  if (end != rows) return 3;
  std::vector<float> priorities(groups.size(), 1.0f);
  if (argc == 9) {
    std::ifstream weights(argv[8]);
    for (float &priority : priorities) {
      if (!(weights >> priority) || !std::isfinite(priority) || priority <= 0.0f) return 5;
    }
    float extra;
    if (weights >> extra || !weights.eof()) return 5;
  }
  std::vector<float> values(static_cast<std::size_t>(rows) * (cols + 1));
  std::ifstream input(argv[1], std::ios::binary);
  input.read(reinterpret_cast<char *>(values.data()), values.size() * sizeof(float));
  if (!input) return 4;

  std::vector<float> labels(rows);
  std::vector<std::uint8_t> features(static_cast<std::size_t>(rows) * cols);
  std::vector<std::vector<float>> breaks(cols);
  for (int i = 0; i < rows; i++) labels[i] = values[static_cast<std::size_t>(i) * (cols + 1)];
  for (int col = 0; col < cols; col++) {
    std::vector<float> sample;
    for (int i = 0; i < rows; i += 11) sample.push_back(values[static_cast<std::size_t>(i) * (cols + 1) + col + 1]);
    std::sort(sample.begin(), sample.end());
    auto &limits = breaks[col];
    for (int bin = 1; bin < binCount; bin++) {
      const float value = sample[sample.size() * bin / binCount];
      if (limits.empty() || value > limits.back()) limits.push_back(value);
    }
    for (int i = 0; i < rows; i++) {
      const auto at = static_cast<std::size_t>(i) * cols + col;
      const auto position = std::lower_bound(limits.begin(), limits.end(), values[static_cast<std::size_t>(i) * (cols + 1) + col + 1]);
      features[at] = position - limits.begin();
    }
  }
  std::vector<float>().swap(values);

  std::vector<float> logit(rows), gradient(rows), hessian(rows);
  std::vector<std::vector<Node>> fitted;
  std::mt19937 random(443091);
  for (int iteration = 0; iteration < iterations; iteration++) {
    std::vector<int> examples;
    examples.reserve(rows / 5);
    for (std::size_t g = 0; g < groups.size(); g++) {
      const Span group = groups[g];
      if (random() % 5 != 0) continue;
      const double lossWeight = priorities[g] / (group.end - group.begin);
      for (int i = group.begin; i < group.end; i++) {
        gradient[i] = lossWeight * (labels[i] - logit[i]);
        hessian[i] = lossWeight;
        examples.push_back(i);
      }
    }
    std::vector<Node> tree;
    auto build = [&](auto &&self, const std::vector<int> &indices, int level) -> int {
      const int node = tree.size();
      tree.emplace_back();
      double sum = 0, curvature = 0;
      for (int i : indices) { sum += gradient[i]; curvature += hessian[i]; }
      tree[node].value = .105 * std::clamp(sum / (curvature + 3.0), -2.6, 2.6);
      if (level == depth || indices.size() < 150) return node;

      std::vector<int> selected;
      for (int col = 0; col < cols; col++) if (random() % 10 < 5) selected.push_back(col);
      const int nBins = cols * binCount;
      std::vector<double> sums(nBins), curvatures(nBins);
      std::vector<int> counts(nBins);
      for (int i : indices) {
        const auto *row = features.data() + static_cast<std::size_t>(i) * cols;
        for (int col : selected) {
          const int box = col * binCount + row[col];
          sums[box] += gradient[i];
          curvatures[box] += hessian[i];
          counts[box]++;
        }
      }
      double best = .01;
      int split = -1, cut = 0;
      for (int col : selected) {
        double gs = 0, hs = 0;
        int seen = 0;
        for (int b = 0; b < static_cast<int>(breaks[col].size()); b++) {
          const auto box = col * binCount + b;
          gs += sums[box]; hs += curvatures[box]; seen += counts[box];
          if (seen < 60 || indices.size() - seen < 60) continue;
          const double remain = sum - gs;
          const double gain = gs * gs / (hs + 3) + remain * remain / (curvature - hs + 3)
            - sum * sum / (curvature + 3);
          if (gain > best) { best = gain; split = col; cut = b; }
        }
      }
      if (split < 0) return node;

      std::vector<int> left, right;
      for (int i : indices) {
        auto &dest = features[static_cast<std::size_t>(i) * cols + split] <= cut ? left : right;
        dest.push_back(i);
      }
      const int leftIndex = self(self, left, level + 1);
      const int rightIndex = self(self, right, level + 1);
      tree[node] = Node{split, leftIndex, rightIndex, cut, 0};
      return node;
    };
    build(build, examples, 0);
    for (int i = 0; i < rows; i++) {
      int node = 0;
      while (tree[node].feature >= 0) {
        const auto &branch = tree[node];
        node = features[static_cast<std::size_t>(i) * cols + branch.feature] <= branch.cut ? branch.left : branch.right;
      }
      logit[i] += tree[node].value;
    }
    fitted.push_back(std::move(tree));
  }

  std::ofstream output(argv[5]);
  output.precision(10);
  output << "{\"mean\":0,\"trees\":[";
  for (std::size_t i = 0; i < fitted.size(); i++) {
    if (i) output << ',';
    output << '[';
    for (std::size_t j = 0; j < fitted[i].size(); j++) {
      if (j) output << ',';
      const auto &node = fitted[i][j];
      output << '[';
      if (node.feature < 0) output << node.value;
      else output << node.feature << ',' << breaks[node.feature][node.cut] << ',' << node.left << ',' << node.right;
      output << ']';
    }
    output << ']';
  }
  output << "]}";
}
