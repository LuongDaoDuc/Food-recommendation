import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useAuth } from '../auth/AuthProvider';
import { ErrorBox } from '../ui';

/** What every planned day is checked against, drawn like a Nutrition Facts panel (no sample numbers). */
function TargetsSpecimen() {
  return (
    <aside className="facts" aria-label="What each planned day is checked against">
      <p className="facts-title">Daily targets</p>
      <p>Every day of your plan is checked against</p>
      <dl>
        <div><dt>Calories</dt><dd>your daily target</dd></div>
        <div><dt>Protein</dt><dd>your range</dd></div>
        <div><dt>Fat</dt><dd>your range</dd></div>
        <div><dt>Carbohydrate</dt><dd>your range</dd></div>
        <div><dt>Sodium</dt><dd>below your limit</dd></div>
      </dl>
      <p className="foot">
        Ranges are calculated from your height, weight, age, activity and goal. Swap a dish or change its servings and
        the day is checked again.
      </p>
    </aside>
  );
}

export function HomePage() {
  const { role, user, trial, startGuest, continueGuest } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const tryAsGuest = async () => {
    setBusy(true);
    setError(null);
    try {
      await startGuest();
      navigate('/meal-plans');
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const backToTrial = () => {
    continueGuest();
    navigate('/meal-plans');
  };

  return (
    <section className="hero">
      <div className="hero-panel">
        <div className="hero-copy">
          <h1>Meal plans that hit your calorie and macro targets</h1>
          <p>
            Enter your body metrics once. Food Recommender works out how much energy, protein, fat and carbohydrate you
            need, then fills 1–7 days with Food.com recipes that fit.
          </p>
          {role === 'anonymous' && (
            <div className="actions">
              {trial === 'paused' ? (
                <button type="button" className="primary" onClick={backToTrial}>Continue your trial</button>
              ) : (
                <button type="button" className="primary" disabled={busy} onClick={() => void tryAsGuest()}>
                  Try without an account (7 days)
                </button>
              )}
              <Link to="/register" className="button">Create account</Link>
              <Link to="/login" className="button">Sign in</Link>
            </div>
          )}
          {role === 'guest' && (
            <div className="actions">
              <Link to="/meal-plans" className="button primary">Create a meal plan</Link>
              <Link to="/recommendations" className="button">Recommendations</Link>
            </div>
          )}
          {user && (
            <div className="actions">
              <p>Signed in as {user.email}.</p>
              <Link to="/recommendations" className="button primary">Recommended for you</Link>
              <Link to="/meal-plans" className="button">Meal plans</Link>
              <Link to="/profile" className="button">Health profile</Link>
            </div>
          )}
          <ErrorBox error={error} />
        </div>
        <TargetsSpecimen />
      </div>
      <ul className="features">
        <li>
          <b>Recommendations that learn from you</b>
          <p>Rate the recipes you cook. Suggestions combine your ratings with recipe content and popularity, and skip
            diets and ingredients you rule out.</p>
        </li>
        <li>
          <b>Swap one dish, keep the rest</b>
          <p>Don't like something in your plan? Replace that dish or set it to 0.5–2 servings without rebuilding the
            whole plan.</p>
        </li>
        <li>
          <b>Over 500,000 recipes</b>
          <p>Search Food.com recipes by name or ingredient, with steps, photos where available and nutrition per
            serving.</p>
        </li>
      </ul>
      <p className="muted small">
        Nutrition comes from Food.com: grams per serving where published, otherwise converted from % Daily Value. It is
        not medical advice. Food Recommender is designed for adults aged 18–45.
      </p>
    </section>
  );
}
