/** Trimmed copies of the markup Greenhouse and Lever really serve. */

export const GREENHOUSE_URL = 'https://boards.greenhouse.io/acme/jobs/4001';
export const LEVER_URL = 'https://jobs.lever.co/leverco/0a1b2c3d-1111-2222-3333-444455556666/apply';

export const GREENHOUSE_HTML = `
<div id="main">
  <h1 class="app-title">Backend Engineer</h1>
  <div id="content"><p>Build the APIs that power our robot fleet.</p></div>
  <form id="application_form" action="https://boards.greenhouse.io/acme/jobs/4001" method="post" enctype="multipart/form-data">
    <div class="field"><label for="first_name">First Name <span class="asterisk">*</span></label>
      <input type="text" id="first_name" name="job_application[first_name]" autocomplete="given-name"></div>
    <div class="field"><label for="last_name">Last Name <span class="asterisk">*</span></label>
      <input type="text" id="last_name" name="job_application[last_name]" autocomplete="family-name"></div>
    <div class="field"><label for="email">Email <span class="asterisk">*</span></label>
      <input type="text" id="email" name="job_application[email]"></div>
    <div class="field"><label for="phone">Phone</label>
      <input type="text" id="phone" name="job_application[phone]"></div>
    <div class="field"><label for="job_application_location">Location (City)</label>
      <input type="text" id="job_application_location" name="job_application[location]"></div>
    <div id="resume_fieldset"><label>Resume/CV</label>
      <input type="file" id="resume" name="job_application[resume]" accept=".pdf,.doc,.docx"></div>
    <div id="custom_fields">
      <div class="field"><label for="question_1001">LinkedIn Profile</label>
        <input type="text" id="question_1001" name="job_application[answers_attributes][0][text_value]"></div>
      <div class="field"><label for="question_1002">GitHub URL</label>
        <input type="text" id="question_1002" name="job_application[answers_attributes][1][text_value]"></div>
      <div class="field"><label for="question_1003">Website / Portfolio</label>
        <input type="text" id="question_1003" name="job_application[answers_attributes][2][text_value]"></div>
      <div class="field"><label for="question_1004">What is your notice period?</label>
        <input type="text" id="question_1004" name="job_application[answers_attributes][3][text_value]"></div>
      <div class="field"><label for="question_1005">Expected CTC (in LPA)</label>
        <input type="text" id="question_1005" name="job_application[answers_attributes][4][text_value]"></div>
      <div class="field"><label for="question_2001">Why do you want to work at Acme? <span class="asterisk">*</span></label>
        <textarea id="question_2001" name="job_application[answers_attributes][5][text_value]"></textarea></div>
      <div class="field"><label for="question_2002">Anything else we should know?</label>
        <textarea id="question_2002" name="job_application[answers_attributes][6][text_value]">Already typed by the candidate</textarea></div>
    </div>
    <div class="field"><label for="account_password">Create a password</label><input type="password" id="account_password" name="account_password"></div>
    <div class="field"><label for="otp">Enter the one-time code we emailed you</label><input type="text" id="otp" name="otp_code"></div>
    <div class="g-recaptcha" data-sitekey="abc"><textarea id="g-recaptcha-response" name="g-recaptcha-response"></textarea></div>
    <div class="actions">
      <button type="submit" id="submit_app" class="button">Submit Application</button>
      <input type="submit" id="submit_input" value="Submit">
    </div>
  </form>
</div>`;

export const LEVER_HTML = `
<div class="posting-headline"><h2>Data Engineer</h2></div>
<div class="section-wrapper page-full-width"><p>Own our data platform end to end.</p></div>
<form id="application-form" method="POST" action="/leverco/0a1b2c3d-1111-2222-3333-444455556666/apply">
  <div class="application-question resume">
    <label><div class="application-label">Resume/CV <span class="required">✱</span></div>
      <div class="application-field"><input type="file" id="resume-upload-input" name="resume"></div></label>
  </div>
  <div class="application-question">
    <label><div class="application-label">Full name <span class="required">✱</span></div>
      <div class="application-field"><input type="text" name="name" required></div></label>
  </div>
  <div class="application-question">
    <label><div class="application-label">Email <span class="required">✱</span></div>
      <div class="application-field"><input type="email" name="email" required></div></label>
  </div>
  <div class="application-question">
    <label><div class="application-label">Phone</div>
      <div class="application-field"><input type="text" name="phone"></div></label>
  </div>
  <div class="application-question">
    <label><div class="application-label">Current location</div>
      <div class="application-field"><input type="text" name="location"></div></label>
  </div>
  <div class="application-question">
    <label><div class="application-label">Current company</div>
      <div class="application-field"><input type="text" name="org"></div></label>
  </div>
  <div class="application-question">
    <label><div class="application-label">LinkedIn URL</div>
      <div class="application-field"><input type="text" name="urls[LinkedIn]"></div></label>
  </div>
  <div class="application-question">
    <label><div class="application-label">GitHub URL</div>
      <div class="application-field"><input type="text" name="urls[GitHub]"></div></label>
  </div>
  <div class="application-question">
    <label><div class="application-label">Portfolio URL</div>
      <div class="application-field"><input type="text" name="urls[Portfolio]"></div></label>
  </div>
  <div class="application-question custom-question">
    <label><div class="application-label">Notice period (days)</div>
      <div class="application-field"><input type="text" name="cards[7c1e][field0]"></div></label>
  </div>
  <div class="application-question custom-question">
    <label><div class="application-label">Expected CTC</div>
      <div class="application-field"><input type="text" name="cards[7c1e][field1]"></div></label>
  </div>
  <div class="application-question custom-question">
    <label><div class="application-label">What draws you to this role?</div>
      <div class="application-field"><textarea name="cards[7c1e][field2]"></textarea></div></label>
  </div>
  <div class="application-question">
    <label><div class="application-label">Additional information</div>
      <div class="application-field"><textarea name="comments"></textarea></div></label>
  </div>
  <div class="h-captcha"><textarea name="h-captcha-response"></textarea></div>
  <button type="submit" id="btn-submit" class="template-btn-submit">Submit application</button>
</form>`;
