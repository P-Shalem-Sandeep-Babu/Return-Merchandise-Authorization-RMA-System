/**
 * IntelliReturn Chart.js Visualizations Module
 * Renders restrained, editorial-grade Doughnut & Bar charts for Support Agent analytics.
 */
(function (window) {
  'use strict';

  let triageChartInstance = null;
  let reasonChartInstance = null;

  function destroyCharts() {
    if (triageChartInstance) {
      triageChartInstance.destroy();
      triageChartInstance = null;
    }
    if (reasonChartInstance) {
      reasonChartInstance.destroy();
      reasonChartInstance = null;
    }
  }

  function renderAdminCharts(analytics) {
    if (typeof window.Chart === 'undefined') {
      return;
    }

    destroyCharts();

    const triageCanvas = document.getElementById('chart-triage-breakdown');
    const reasonCanvas = document.getElementById('chart-reason-codes');

    if (triageCanvas) {
      const tb = analytics.triageBreakdown || {};
      triageChartInstance = new window.Chart(triageCanvas.getContext('2d'), {
        type: 'doughnut',
        data: {
          labels: ['AI Auto-Approved', 'Pending Review', 'Rejected'],
          datasets: [
            {
              data: [
                Number(tb.autoApproved ?? tb.AI_AUTO_APPROVED ?? 0),
                Number(tb.pendingReview ?? tb.PENDING_REVIEW ?? 0),
                Number(tb.rejected ?? tb.REJECTED ?? 0),
              ],
              backgroundColor: ['#111827', '#D97706', '#DC2626'],
              borderColor: '#FFFFFF',
              borderWidth: 2,
              hoverOffset: 4,
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          cutout: '70%',
          plugins: {
            legend: {
              position: 'right',
              labels: {
                usePointStyle: true,
                pointStyle: 'circle',
                boxWidth: 7,
                boxHeight: 7,
                padding: 14,
                color: '#4B5563',
                font: { family: "'Plus Jakarta Sans', sans-serif", size: 12, weight: '500' },
              },
            },
            tooltip: {
              backgroundColor: '#111827',
              titleFont: { family: "'Plus Jakarta Sans', sans-serif", size: 12 },
              bodyFont: { family: "'JetBrains Mono', monospace", size: 11.5 },
              padding: 10,
              cornerRadius: 6,
            },
          },
        },
      });
    }

    if (reasonCanvas) {
      const rb = analytics.reasonBreakdown || {};
      const labels = [
        'Transit Damage',
        'Defective',
        'Wrong Item',
        'Not Described',
        'Changed Mind',
      ];
      const values = [
        Number(rb.DAMAGED_IN_TRANSIT || 0),
        Number(rb.DEFECTIVE || 0),
        Number(rb.WRONG_ITEM || 0),
        Number(rb.NOT_AS_DESCRIBED || 0),
        Number(rb.CHANGED_MIND || 0),
      ];

      reasonChartInstance = new window.Chart(reasonCanvas.getContext('2d'), {
        type: 'bar',
        data: {
          labels,
          datasets: [
            {
              label: 'RMAs',
              data: values,
              backgroundColor: '#1F2937',
              hoverBackgroundColor: '#2563EB',
              borderRadius: 4,
              maxBarThickness: 32,
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: { display: false },
            tooltip: {
              backgroundColor: '#111827',
              bodyFont: { family: "'JetBrains Mono', monospace", size: 11.5 },
              padding: 10,
              cornerRadius: 6,
            },
          },
          scales: {
            x: {
              grid: { display: false },
              border: { color: '#E5E7EB' },
              ticks: {
                color: '#4B5563',
                font: { family: "'Plus Jakarta Sans', sans-serif", size: 11 },
              },
            },
            y: {
              beginAtZero: true,
              border: { display: false },
              ticks: {
                precision: 0,
                color: '#6B7280',
                font: { family: "'JetBrains Mono', monospace", size: 11 },
              },
              grid: { color: '#F1F5F9' },
            },
          },
        },
      });
    }
  }

  window.IntelliCharts = {
    renderAdminCharts,
    destroyCharts,
  };
})(window);
