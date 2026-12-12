import { DEFAULT_WEIGHTS, GOAL_LABELS, METRICS, weightTotal, type Goal, type MetricWeights } from "@/lib/experiment";

type Props = {
  goal: Goal;
  weights: MetricWeights;
  onGoal: (goal: Goal) => void;
  onWeights: (weights: MetricWeights) => void;
};

export function ExperimentGoal({ goal, weights, onGoal, onWeights }: Props) {
  const total = weightTotal(weights);
  const weighted = goal === "weighted";
  return (
    <section className="card experiment-goal" aria-labelledby="goal-heading">
      <h2 className="section-title" id="goal-heading">어떤 결과를 우선할까요?</h2>
      <div className="goal-options">
        {(["weighted", ...METRICS] as const).map(key => (
          <label key={key} className={goal === key ? "goal-option selected" : "goal-option"}>
            <input type="radio" name="primary_metric" value={key}
              checked={goal === key} onChange={() => onGoal(key)} />
            {GOAL_LABELS[key]}
          </label>
        ))}
      </div>
      {weighted ? (
        <details className="weight-settings">
          <summary>
            가중치 조정
            <span>{METRICS.map(key => `${GOAL_LABELS[key]} ${total ? Number((weights[key] * 100 / total).toFixed(1)) : 0}%`).join(" · ")}</span>
          </summary>
          <div className="row cols-4">
            {METRICS.map(key => (
              <div key={key}>
                <label htmlFor={`weight-${key}`}>{GOAL_LABELS[key]}</label>
                <input type="number" id={`weight-${key}`} min={0} max={100} step="any"
                  value={weights[key]} onChange={e => onWeights({ ...weights, [key]: Number(e.target.value) })} />
              </div>
            ))}
          </div>
          <div className="weight-note">
            <span>네 값의 합을 100%로 환산합니다. 0인 지표는 종합 점수에서 제외됩니다.</span>
            <button className="btn-link" type="button" onClick={() => onWeights(DEFAULT_WEIGHTS)}>기본값 복원</button>
          </div>
        </details>
      ) : (
        <p className="muted">{GOAL_LABELS[goal]}의 평균 점수로 판정합니다. 다른 세 지표도 리포트에서 확인할 수 있습니다.</p>
      )}
      {weighted && total <= 0 && <p className="msg err">한 가지 이상의 가중치를 0보다 크게 설정하세요.</p>}
    </section>
  );
}
