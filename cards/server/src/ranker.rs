//! A LightGBM model, loaded from its text dump and evaluated in process: a sum over trees of
//! the leaf each feature vector reaches. Only numeric splits are used (no categoricals, no
//! missing values), so a node sends a vector left when its feature is at most the threshold.

use anyhow::{anyhow, Result};

struct Tree {
    feature: Vec<usize>,
    threshold: Vec<f64>,
    left: Vec<i32>,
    right: Vec<i32>,
    leaf: Vec<f64>,
}

pub struct Model {
    trees: Vec<Tree>,
    pub n_features: usize,
}

fn nums<T: std::str::FromStr>(v: &str) -> Result<Vec<T>> {
    v.split_whitespace().map(|x| x.parse::<T>().map_err(|_| anyhow!("bad number {x}"))).collect()
}

impl Model {
    pub fn parse(text: &str) -> Result<Model> {
        let mut trees = Vec::new();
        let mut n_features = 0;
        let mut cur: Option<Tree> = None;
        for line in text.lines() {
            let Some((k, v)) = line.split_once('=') else { continue };
            match k {
                "max_feature_idx" => n_features = v.trim().parse::<usize>()? + 1,
                "Tree" => {
                    if let Some(t) = cur.take() {
                        trees.push(t);
                    }
                    cur = Some(Tree { feature: vec![], threshold: vec![], left: vec![], right: vec![], leaf: vec![] });
                }
                "split_feature" => cur.as_mut().ok_or(anyhow!("split before tree"))?.feature = nums(v)?,
                "threshold" => cur.as_mut().ok_or(anyhow!("threshold before tree"))?.threshold = nums(v)?,
                "left_child" => cur.as_mut().ok_or(anyhow!("left before tree"))?.left = nums(v)?,
                "right_child" => cur.as_mut().ok_or(anyhow!("right before tree"))?.right = nums(v)?,
                "leaf_value" => cur.as_mut().ok_or(anyhow!("leaf before tree"))?.leaf = nums(v)?,
                "decision_type" if v.split_whitespace().any(|d| d != "2" && d != "0") => {
                    return Err(anyhow!("only numeric splits are supported"));
                }
                _ => {}
            }
            if line.starts_with("end of trees") {
                break;
            }
        }
        if let Some(t) = cur.take() {
            trees.push(t);
        }
        Ok(Model { trees, n_features })
    }

    pub fn predict(&self, x: &[f32]) -> f32 {
        let mut sum = 0.0f64;
        for t in &self.trees {
            if t.feature.is_empty() {
                sum += t.leaf.first().copied().unwrap_or(0.0);
                continue;
            }
            let mut node = 0i32;
            while node >= 0 {
                let n = node as usize;
                let v = x.get(t.feature[n]).copied().unwrap_or(0.0) as f64;
                node = if v <= t.threshold[n] { t.left[n] } else { t.right[n] };
            }
            sum += t.leaf[(-node - 1) as usize];
        }
        sum as f32
    }
}
